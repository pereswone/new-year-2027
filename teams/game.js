import { questions } from "./questions.js";

export const teams = ["1", "2", "3", "4", "5"];

export function members(game, team) {
  return Object.entries(game?.players || {}).filter(([slot, player]) => player && slot[0] === team);
}

export function activeTeams(game) {
  return teams.filter(team => members(game, team).length);
}

export function title(game, team) {
  return game?.names?.[team] || "Команда " + team;
}

export function choice(game) {
  return game?.picks?.[game.round];
}

export function start(game, id) {
  const active = activeTeams(game);
  if (game.status !== "lobby" || active.length < 2) return;
  game.status = "playing";
  game.turn = active[0];
  game.round = id;
  return game;
}

export function finish(game) {
  if (game.status !== "playing") return;
  game.status = "finished";
  delete game.turn;
  delete game.round;
  delete game.picks;
  delete game.answer;
  return game;
}

export function grade(game, verdict, id) {
  const question = questions[choice(game)];
  if (game.status !== "playing" || !question || !game.answer || game.used?.[question.id]) return;
  const delta = { correct: question.points, wrong: -question.points, pass: 0 }[verdict];
  if (delta === undefined) return;
  game.scores ??= {};
  game.scores[game.turn] = (game.scores[game.turn] || 0) + delta;
  game.last = { team: game.turn, delta, id: question.id, answer: game.answer };
  game.used ??= {};
  game.used[question.id] = true;
  delete game.answer;
  delete game.picks;
  if (Object.keys(questions).every(key => game.used[key])) {
    return finish(game);
  } else {
    const active = activeTeams(game);
    game.turn = active[(active.indexOf(game.turn) + 1) % active.length];
    game.round = id;
  }
  return game;
}
