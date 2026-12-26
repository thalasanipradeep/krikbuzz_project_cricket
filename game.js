// Pure match logic: no I/O, so it is easy to test.
export const TEAMS = [
  { name: 'Hyderabad Hawks', bat: ['Arjun','Rohit','Sameer','Vikram','Naveen','Imran','Kiran','Faiz','Manoj','Deepak','Ravi'] },
  { name: 'Mumbai Mariners', bat: ['Aditya','Karan','Yash','Nikhil','Pranav','Suresh','Tanmay','Harsh','Zaid','Mohit','Ajay'] },
];
export const newInnings = (game = 1, innings = 1, target = null) =>
  ({ game, innings, target, runs: 0, wickets: 0, legal: 0, started: 0, overRuns: 0, striker: 0, non: 1, next: 2 });

export const overs = legal => `${Math.floor(legal / 6)}.${legal % 6}`;
export const bucketOf = runs => (runs <= 5 ? 0 : runs <= 10 ? 1 : 2);
export const BUCKETS = ['0-5', '6-10', '11+'];
export const points = (guess, actual) => {
  const d = Math.abs(BUCKETS.indexOf(guess) - BUCKETS.indexOf(actual));
  return d === 0 ? 10 : d === 1 ? 3 : 0;
};
// The only over open for predictions: the next one that has not started.
export const nextOver = s =>
  s.started < 20 ? { game: s.game, innings: s.innings, over: s.started + 1 }
  : s.innings === 1 ? { game: s.game, innings: 2, over: 1 }
  : { game: s.game + 1, innings: 1, over: 1 };

export function bowl(prev, rnd = Math.random) {
  const s = { ...prev };
  const bat = TEAMS[s.innings - 1].bat, field = TEAMS[2 - s.innings].bat;
  const over = Math.floor(s.legal / 6) + 1;
  if (s.started !== over) { s.started = over; s.overRuns = 0; }
  const r = rnd();
  const extra = r < 0.04 ? 'wide' : r < 0.05 ? 'noball' : null;
  const wicket = !extra && r > 0.95;
  const runs = extra ? 1 : wicket ? 0 : [0,0,0,1,1,1,1,2,2,3,4,4,6][Math.floor(rnd() * 13)];
  const ball = { game: s.game, innings: s.innings, over, team: TEAMS[s.innings - 1].name,
    batter: bat[s.striker], bowler: field[6 + ((over - 1) % 5)], runs, extra, wicket };
  s.runs += runs; s.overRuns += runs;
  if (!extra) s.legal++;
  ball.ball = s.legal - (over - 1) * 6;
  if (wicket) { s.wickets++; s.striker = s.next++; }
  else if (!extra && runs % 2) [s.striker, s.non] = [s.non, s.striker];
  const overDone = !extra && s.legal % 6 === 0;
  if (overDone) [s.striker, s.non] = [s.non, s.striker];
  const inningsDone = s.wickets === 10 || s.legal === 120 || (s.target !== null && s.runs >= s.target);
  ball.score = { runs: s.runs, wickets: s.wickets, overs: overs(s.legal), target: s.target,
    runRate: s.legal ? +(s.runs * 6 / s.legal).toFixed(2) : 0 };
  if (overDone || inningsDone) ball.overResult = { over, runs: s.overRuns, bucket: BUCKETS[bucketOf(s.overRuns)] };
  const after = !inningsDone ? s
    : s.innings === 1 ? newInnings(s.game, 2, s.runs + 1) : newInnings(s.game + 1);
  return { ball, after };
}
