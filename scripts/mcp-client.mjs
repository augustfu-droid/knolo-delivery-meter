/**
 * Minimal MCP stdio client used to exercise the real @knolo/mcp server.
 *
 * Framing is newline-delimited JSON-RPC 2.0 as used by the published
 * @knolo/mcp 0.2.5 server. No MCP SDK dependency is needed. The client only
 * speaks to a local child process; nothing here opens a network socket.
 */

import { spawn } from 'node:child_process';
import { MCP_BIN, ROOT } from './lib.mjs';

export class McpStdioClient {
  constructor({ configPath, cwd = ROOT, timeoutMs = 20000 } = {}) {
    this.configPath = configPath;
    this.cwd = cwd;
    this.timeoutMs = timeoutMs;
    this.child = null;
    this.buffer = '';
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';
    this.exited = false;
    this.exitInfo = null;
  }

  async start() {
    this.child = spawn(process.execPath, [MCP_BIN, '--config', this.configPath], {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.#onData(chunk));
    this.child.stderr.on('data', (chunk) => {
      this.stderr += chunk;
    });
    this.child.on('exit', (code, signal) => {
      this.exited = true;
      this.exitInfo = { code, signal };
      for (const { reject } of this.pending.values()) {
        reject(new Error(`knolo-mcp exited early (code=${code}, signal=${signal}): ${this.stderr.trim()}`));
      }
      this.pending.clear();
    });
    this.child.on('error', (error) => {
      for (const { reject } of this.pending.values()) reject(error);
      this.pending.clear();
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('knolo-mcp did not spawn')), 5000);
      this.child.once('spawn', () => {
        clearTimeout(timer);
        resolve();
      });
      this.child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    return this;
  }

  #onData(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue; // The server should only write JSON-RPC on stdout; ignore stray lines.
      }
      if (message.id !== undefined && this.pending.has(message.id)) {
        const { resolve, reject, timer } = this.pending.get(message.id);
        clearTimeout(timer);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(`MCP error ${message.error.code}: ${message.error.message}`));
        else resolve(message.result);
      }
    }
  }

  request(method, params = {}) {
    if (!this.child || this.exited) return Promise.reject(new Error('knolo-mcp is not running'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out after ${this.timeoutMs} ms: ${method}`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method, params = {}) {
    if (!this.child || this.exited) throw new Error('knolo-mcp is not running');
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async initialize(clientInfo = { name: 'delivery-meter-evidence-client', version: '1.0.0' }) {
    const result = await this.request('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo,
    });
    this.notify('notifications/initialized', {});
    return result;
  }

  async listTools() {
    return this.request('tools/list', {});
  }

  /**
   * Call a tool. Returns { parsed, structured, text, isError }.
   * Throws when the server reports isError or a JSON-RPC error.
   */
  async callTool(name, args) {
    const result = await this.request('tools/call', { name, arguments: args });
    const text = result?.content?.find((c) => c.type === 'text')?.text ?? '';
    if (result?.isError) throw new Error(`${name} returned isError: ${text}`);
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { parsed, structured: result?.structuredContent ?? null, text, isError: false };
  }

  async close() {
    if (!this.child) return;
    try {
      this.child.stdin.end();
    } catch {
      // ignore
    }
    if (!this.exited) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (!this.exited) this.child.kill('SIGTERM');
          resolve();
        }, 1500);
        this.child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    if (!this.exited) this.child.kill('SIGKILL');
  }
}
