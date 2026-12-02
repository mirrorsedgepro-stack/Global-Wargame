#!/usr/bin/env node
// A recorded game, ruled with no browser: the same adjudicator engine.html
// runs, read out of engine.html itself (the code between its @headless marks).
//
//   node pack/replay.mjs game.json     (or the game on standard input)
//   node pack/replay.mjs --cards       the catalogue: cards and counters
//   node pack/replay.mjs --self-test
//
// Prints {log: [{turn, player, country, card, title, target, outcome, net,
// counter, attackerDeltas, targetDeltas} ...], favourability: {country: n}},
// or {error: "..."} and exit status 1 when the record is refused.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const window = {};
vm.runInNewContext(readFileSync(root + 'engine-data.js', 'utf8'), { window });
const data = window.__ENGINE_DATA;

const html = readFileSync(root + 'engine.html', 'utf8');
const parts = html.split('// @headless-begin').slice(1).map(p => {
  const end = p.indexOf('// @headless-end');
  if (end < 0) throw new Error('engine.html: a @headless-begin has no @headless-end');
  return p.slice(p.indexOf('\n'), end);
});
if (parts.length < 2) throw new Error('engine.html: the @headless marks are missing');
const core = vm.runInNewContext(
  `const CARDS = data.cards, COUNTERS = data.counters || {};\n${parts.join('\n')}
   ;({ createWorld, resolvePlay, replayProblem, endOfTurnMarketUpdate, favourabilityScore, canonicalActor })`,
  { data });

function run(record) {
  const world = core.createWorld();
  const problem = core.replayProblem(record, world, data.cards);
  if (problem) return { error: problem };
  const card = id => data.cards.find(c => c.id === id);
  const players = record.players.map(p => ({ name: p.name, country: core.canonicalActor(p.country) }));
  const log = [];
  let turn = 1, seq = 0;
  record.plays.forEach((pl, i) => {
    const idx = i % players.length, p = players[idx];
    if (pl.skip) {
      log.push({ turn, player: p.name, country: p.country, card: null, outcome: 'PARTIAL', net: 0 });
    } else {
      const counter = pl.counter ? card(pl.counter.card) : null;
      const defender = pl.counter ? players[pl.counter.player].country : null;
      const r = core.resolvePlay(world, card(pl.card), counter, p.country, defender, turn, ++seq);
      log.push({ turn, player: p.name, country: p.country, card: pl.card, title: card(pl.card).title, target: r.targetCountry,
        outcome: r.res.outcome, net: r.res.net, counter: pl.counter ? pl.counter.card : null,
        attackerDeltas: r.attackerDeltas, targetDeltas: r.targetDeltas });
    }
    // as engine.html's finishPlayerTurn: one market tick a round, after the last player
    if (idx === players.length - 1) { core.endOfTurnMarketUpdate(world); turn += 1; }
  });
  const favourability = Object.fromEntries(players.map(p => [p.country, core.favourabilityScore(world.countries[p.country])]));
  return { log, favourability };
}

const arg = process.argv[2];
if (arg === '--cards') {
  // actors by the names the world's ledgers go by, as the engine itself reads them
  console.log(JSON.stringify({ cards: data.cards.map(c => ({ ...c, actors: (c.actors || []).map(core.canonicalActor) })), counters: data.counters || {} }));
} else if (arg === '--self-test') {
  const assert = (await import('node:assert')).strict;
  const record = { format: 'global-wargame-replay/1', title: 't', players: [{ name: 'A', country: 'United States' }, { name: 'B', country: 'China' }],
    plays: [{ card: data.cards.find(c => c.actors.includes('United States')).id }, { skip: true }, { skip: true }, { card: data.cards.find(c => c.actors.includes('China')).id }] };
  const a = run(record), b = run(record);
  assert.deepEqual(a, b, 'the same record must rule the same way twice');
  assert.equal(a.log.length, 4);
  assert.deepEqual(a.log.map(e => e.turn), [1, 1, 2, 2]);
  assert.ok(['BEST', 'PARTIAL', 'BACKFIRE'].includes(a.log[0].outcome));
  assert.match(run({ ...record, plays: [{ card: 'NO-SUCH' }] }).error, /no such card/);
  assert.match(run({ ...record, players: [record.players[0], record.players[0]] }).error, /same country/);
  assert.match(run({}).error, /Not a recorded game/);
  console.log('ok', JSON.stringify(a.log.map(e => [e.card, e.outcome, e.net])));
} else {
  let record = null;
  try { record = JSON.parse(readFileSync(arg || 0, 'utf8')); } catch (e) { /* refused below */ }
  const out = run(record);
  console.log(JSON.stringify(out));
  if (out.error) process.exit(1);
}
