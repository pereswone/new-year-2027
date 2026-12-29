import { questions } from "./questions.js";

export function lobby() {
  return { status: "lobby" };
}

export function turn(chooser, id) {
  return { chooser, id };
}

export function move(round) {
  return round?.actions?.[round.id] || {};
}

export function remaining(round, now) {
  return Math.max(0, round.start + round.duration - (round.paused ?? now));
}

export function settle(game, verdict, nextId, now) {
  const round = game.round;
  const { choice, claim, answer } = move(round);
  const question = questions[choice];
  if (!question || !round.start || game.used?.[choice]) return;
  if (verdict === "timeout") {
    if (answer || round.paused || remaining(round, now) > 0) return;
  } else if (!answer || !claim || !["correct", "wrong"].includes(verdict)) {
    return;
  }

  const player = Object.values(game.players).find(p => p?.uid === claim);
  if (claim && !player) return;
  const delta = player ? (verdict === "correct" ? question.points : -question.points) : 0;
  if (player) player.score += delta;
  game.used ??= {};
  game.used[choice] = true;
  game.last = { choice, delta, name: player?.name || "Без перехвата" };
  if (Object.keys(game.used).length === Object.keys(questions).length) {
    game.status = "finished";
    delete game.round;
  } else {
    game.round = turn(verdict === "correct" ? claim : round.chooser, nextId);
  }
  return game;
}
