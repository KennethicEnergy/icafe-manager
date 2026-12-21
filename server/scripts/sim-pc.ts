/**
 * Pretend to be a gaming PC, for testing without Windows.
 * Usage: npm run sim-pc -- PC01 [ws://localhost:4000/ws/client]
 * Then type commands: register <user> <pin> | login <user> <pin> | logout | call | quit
 */
import 'dotenv/config';
import WebSocket from 'ws';
import readline from 'node:readline';

const pcName = process.argv[2] ?? 'SIM01';
const url = process.argv[3] ?? `ws://localhost:${process.env.PORT ?? 4000}/ws/client`;
const ws = new WebSocket(url);

ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', pcName, key: process.env.CLIENT_KEY, version: 'sim' }));
  setInterval(() => ws.send(JSON.stringify({ type: 'heartbeat' })), 5000);
  console.log(`[${pcName}] connected to ${url}`);
});
ws.on('message', (data) => console.log(`[${pcName}] <-`, data.toString()));
ws.on('close', (code, reason) => {
  console.log(`[${pcName}] closed`, code, reason.toString());
  process.exit(0);
});

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const [cmd, a, b] = line.trim().split(/\s+/);
  if (cmd === 'register') ws.send(JSON.stringify({ type: 'register', username: a, pin: b }));
  else if (cmd === 'login') ws.send(JSON.stringify({ type: 'login', username: a, pin: b }));
  else if (cmd === 'logout') ws.send(JSON.stringify({ type: 'logout' }));
  else if (cmd === 'call') ws.send(JSON.stringify({ type: 'callStaff' }));
  else if (cmd === 'quit') ws.close();
});
