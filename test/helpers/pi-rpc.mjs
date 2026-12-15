import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const extension = process.env.AGENT_CHANNEL_TEST_PI_EXTENSION ??
  fileURLToPath(new URL('../../.pi/extensions/agent-channel.ts', import.meta.url));
export const waitFor = (events, event, timeout = 16_000) =>
  once(events, event, { signal: AbortSignal.timeout(timeout) }).then(([value]) => value);

export function launchPi(piCli, project, home, tools = 'agent_channel_send,agent_channel_read,agent_channel_reply,agent_channel_ack', { session, installed = false } = {}) {
  const child = spawn(process.execPath, [piCli, '--mode', 'rpc', '--approve', ...(session ? ['--session', session] : ['--no-session']),
    '--model', 'fixture/smoke', ...(installed ? [] : ['--no-extensions', '--extension', extension]), '--tools', tools], {
    cwd: project, env: { ...process.env, PI_CODING_AGENT_DIR: home, AGENT_CHANNEL_DESKTOP_DATA: home }, windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const events = new EventEmitter();
  const trace = [];
  function log(value) { if (trace.push(value) > 20) trace.shift(); }
  const send = frame => child.stdin.write(`${JSON.stringify(frame)}\n`);
  child.stdin.on('error', error => log(error.message));
  child.stderr.setEncoding('utf8').on('data', log);
  const closed = new Promise(resolve => child.once('close', resolve));
  child.on('error', error => log(error.message));
  createInterface({ input: child.stdout }).on('line', line => {
    let frame;
    try { frame = JSON.parse(line); } catch { log(line); return; }
    log([frame.type, frame.id, frame.method, frame.success, frame.message?.errorMessage ?? frame.error]);
    if (frame.type === 'extension_ui_request' && frame.method === 'confirm') {
      send({ id: frame.id, type: 'extension_ui_response', confirmed: true });
    } else if (frame.type === 'response') events.emit(`response:${frame.id}`, frame);
    else events.emit(frame.type, frame);
  });
  let n = 0;
  async function request(command) {
    const id = String(++n);
    const response = waitFor(events, `response:${id}`, 8000);
    send({ ...command, id });
    const frame = await response;
    if (!frame.success) throw new Error(JSON.stringify(frame));
    return frame.data;
  }
  return {
    trace, events, request,
    prompt: message => request({ type: 'prompt', message }),
    async close({ graceful = false, signal = 'SIGTERM' } = {}) {
      if (graceful) child.stdin.end();
      else child.kill(signal);
      await closed;
    },
  };
}

export const piTool = (name, args) => ({ id: `call_${name}`, type: 'function', index: 0,
  function: { name: `agent_channel_${name}`, arguments: JSON.stringify(args) } });
