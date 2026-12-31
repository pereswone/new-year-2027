import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, sendPasswordResetEmail, signInAnonymously, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getDatabase, ref, onValue, set, runTransaction, serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";
import { firebaseConfig, adminUid } from "../config.js";
import { categories, questions, finalQuestion } from "./questions.js";
import { lobby, turn, move, remaining, settle, beginFinal, gradeFinal } from "./game.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);
const gameRef = ref(db, "cup");
const keysRef = ref(db, "cupKeys");
const slots = [1, 2, 3, 4, 5, 6, 7, 8];
const host = new URLSearchParams(location.search).has("admin");
document.body.classList.toggle("host-view", host);
const $ = id => document.getElementById(id);
const show = (id, visible) => { $(id).hidden = !visible; };
const text = (id, value) => { $(id).textContent = value; };
const now = () => Date.now() + offset;
const players = () => Object.values(game?.players || {}).filter(Boolean);
const player = id => players().find(p => p.uid === id);
const signed = value => value > 0 ? "+" + value : String(value);
let game, keys, uid, offset = 0, online = false, busy = false;
let listeners = [];
let stopGame;
let stopBets, betPath, bets;
let lastRound;
let pendingName = "";

function message(value = "") {
  text("error", value);
  show("error", Boolean(value));
}

async function perform(action) {
  if (busy) return;
  busy = true;
  message();
  for (const b of $("room").querySelectorAll("button")) b.disabled = true;
  try {
    await action();
  } catch (error) {
    const errors = {
      "auth/invalid-credential": "Проверьте почту и пароль ведущего. Если забыли пароль, нажмите «Забыли пароль?».",
      "auth/operation-not-allowed": "Включите этот способ входа в Firebase Authentication.",
      "auth/network-request-failed": "Проверьте подключение к интернету.",
      "auth/too-many-requests": host
        ? "Firebase временно ограничил вход. Для восстановления пароля нажмите «Забыли пароль?». Если письмо не отправляется, повторите позже."
        : "Вход временно ограничен. Попробуйте позже.",
      "PERMISSION_DENIED": "Действие отклонено. Проверьте очередь, время и правила Firebase."
    };
    message(errors[error.code] || error.message);
  } finally {
    busy = false;
    render();
  }
}

function button(label, action, secondary = false) {
  const b = document.createElement("button");
  b.textContent = label;
  b.className = secondary ? "secondary" : "";
  b.onclick = () => perform(action);
  return b;
}

function watch(target, update) {
  listeners.push(onValue(target, snap => {
    update(snap.val());
    render();
  }, () => message("Нет доступа к базе. Проверьте опубликованные правила Firebase и UID ведущего.")));
}

function syncGame() {
  stopGame?.();
  stopGame = undefined;
  game = undefined;
  syncBets();
  if (uid && online) {
    stopGame = onValue(gameRef, snap => {
      game = snap.val();
      syncBets();
      if (game?.round && move(game.round).claim) message();
      render();
    }, () => message("Нет доступа к базе. Проверьте опубликованные правила Firebase и UID ведущего."));
  }
  render();
}

onValue(ref(db, ".info/connected"), snap => {
  online = snap.val();
  text("connection", online ? "В сети" : "Подключение…");
  syncGame();
});
onValue(ref(db, ".info/serverTimeOffset"), snap => { offset = snap.val() || 0; });

show("adminLogin", host);
show("playerLogin", !host);
text("loginTitle", host ? "Вход для ведущего" : "Вход в игру");
text("switch", host ? "Вход для игрока" : "Вход для ведущего");
$("switch").href = host ? "./" : "?admin";

onAuthStateChanged(auth, user => {
  listeners.forEach(stop => stop());
  listeners = [];
  uid = undefined;
  syncBets();
  stopGame?.();
  stopGame = undefined;
  game = undefined;
  keys = undefined;
  show("room", false);
  show("login", true);
  if (!user) return;
  if (host ? user.uid !== adminUid : !user.isAnonymous) {
    if (host && !user.isAnonymous) message("Этот аккаунт не имеет прав ведущего.");
    return;
  }
  uid = user.uid;
  show("room", true);
  show("host", host);
  show("login", false);
  syncGame();
  if (host) watch(keysRef, value => { keys = value; });
});

$("recover").onclick = () => perform(async () => {
  const email = $("email");
  show("recoveryStatus", false);
  if (!email.reportValidity()) return;
  $("recover").disabled = true;
  try {
    await sendPasswordResetEmail(auth, email.value.trim());
    text("recoveryStatus", "Если эта почта зарегистрирована, на неё придёт ссылка для смены пароля. Проверьте также папку «Спам».");
    show("recoveryStatus", true);
  } finally {
    $("recover").disabled = false;
  }
});

$("adminLogin").onsubmit = event => {
  event.preventDefault();
  show("recoveryStatus", false);
  perform(async () => {
    const result = await signInWithEmailAndPassword(auth, $("email").value.trim(), $("password").value);
    $("password").value = "";
    if (result.user.uid !== adminUid) {
      await signOut(auth);
      throw new Error("Этот аккаунт не имеет прав ведущего.");
    }
  });
};

$("playerLogin").onsubmit = event => {
  event.preventDefault();
  perform(async () => {
    if (!$("name").value.trim()) throw new Error("Введите имя.");
    pendingName = $("name").value.trim();
    if (!auth.currentUser?.isAnonymous) await signInAnonymously(auth);
  });
};

$("logout").onclick = () => perform(async () => {
  if (!host && player(uid) && game.status !== "finished") {
    if (!confirm("После выхода вы потеряете доступ к своему месту. Выйти?")) return;
  }
  await signOut(auth);
  pendingName = "";
  $("name").value = "";
});

function validKeys(data) {
  return data && typeof data.final === "string" && data.final.trim() &&
    Object.keys(data).length === Object.keys(questions).length + 1 &&
    Object.keys(questions).every(id => typeof data[id] === "string" && data[id].trim());
}

$("file").onchange = () => perform(async () => {
  const file = $("file").files[0];
  if (!file) return;
  $("file").value = "";
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error("Выберите файл full-answers.json.");
  }
  if (!validKeys(data)) throw new Error("Ключ должен содержать 100 ответов и суперфинал.");
  await set(keysRef, data);
});

async function change(update) {
  const expected = game;
  const result = await runTransaction(gameRef, current => {
    if (current?.status !== expected?.status || current?.round?.id !== expected?.round?.id ||
        current?.final?.id !== expected?.final?.id) return;
    return update(current);
  }, { applyLocally: false });
  if (!result.committed) throw new Error("Состояние игры изменилось. Проверьте табло.");
}

$("reset").onclick = () => perform(async () => {
  if (game && !confirm("Удалить игроков, очки и историю этой игры?")) return;
  await change(lobby);
});

async function join() {
  const name = pendingName.trim();
  if (!name) throw new Error("Введите имя.");
  const slot = slots.find(n => !game.players?.[n]);
  if (!slot) return;
  const result = await runTransaction(ref(db, "cup/players/" + slot),
    current => current ? undefined : { name, uid, score: 0 }, { applyLocally: false });
  if (!result.committed) throw new Error("Это место заняли. Нажмите «Занять место» ещё раз.");
}

function renderLobby() {
  const controls = $("controls");
  text("status", "Лобби · " + players().length + " из " + slots.length);
  if (host) {
    const count = players().length;
    if (!count) {
      controls.textContent = "Ждём первого игрока. Для теста достаточно одного, для игры нужны от двух до восьми.";
    } else if (validKeys(keys)) {
      const label = count === 1 ? "Начать тест с одним игроком" : "Начать игру";
      controls.append(button(label, () => {
        const id = crypto.randomUUID();
        return change(current => {
          const participants = Object.values(current.players || {}).filter(Boolean);
          if (participants.length !== count || count > slots.length) return;
          current.status = "playing";
          current.round = turn(participants[0].uid, id);
          return current;
        });
      }));
    }
  } else if (player(uid)) {
    controls.textContent = "Вы в игре. Ждём старта от ведущего.";
  } else if (players().length >= slots.length) {
    controls.textContent = "Все места заняты. Вы можете смотреть игру.";
  } else {
    const field = document.createElement("input");
    field.placeholder = "Ваше имя";
    field.setAttribute("aria-label", "Имя игрока");
    field.maxLength = 20;
    field.value = pendingName;
    field.oninput = () => { pendingName = field.value; };
    controls.append(field);
    controls.append(button("Занять место", join));
  }
}

async function act(field, value) {
  const roundId = game.round.id;
  const target = ref(db, "cup/round/actions/" + roundId + "/" + field);
  const result = await runTransaction(target, current => current === null ? value : undefined,
    { applyLocally: false });
  if (!result.committed && game?.round?.id === roundId && !move(game.round)[field]) syncGame();
}

const categorySelect = $("categorySelect");
categorySelect.onchange = () => {
  for (const row of $("grid").children) {
    row.classList.toggle("active-category", row.dataset.category === categorySelect.value);
  }
};

function renderBoard(round) {
  text("progress", "Выбор вопроса · " + Object.keys(game.used || {}).length + " из 100 сыграно");
  const grid = $("grid");
  const selected = categorySelect.value;
  categorySelect.replaceChildren();
  grid.replaceChildren();
  const canChoose = round?.chooser === uid && !move(round).choice;
  for (const category of categories) {
    const available = category.questions.filter(q => !game.used?.[q.id]).length;
    const option = new Option(category.name + " · " + available + " из 10", category.name);
    option.disabled = !available;
    categorySelect.add(option);
    const row = document.createElement("div");
    row.className = "category";
    row.dataset.category = category.name;
    const title = document.createElement("strong");
    title.textContent = category.name;
    row.append(title);
    for (const { id } of category.questions) {
      const used = game.used?.[id];
      const b = button(used ? "✓" : questions[id].points, () => act("choice", id));
      b.setAttribute("aria-label", category.name + " · " + questions[id].points);
      b.disabled = !online || !canChoose || used || busy;
      b.classList.toggle("used", Boolean(used));
      b.classList.toggle("selected", id === move(round).choice);
      row.append(b);
    }
    grid.append(row);
  }
  if (Array.from(categorySelect.options).some(o => o.value === selected && !o.disabled)) {
    categorySelect.value = selected;
  }
  categorySelect.onchange();
}

function judge(verdict) {
  const nextId = crypto.randomUUID();
  return change(current => settle(current, verdict, nextId, now()));
}

function revealButton(id) {
  const reveal = document.createElement("button");
  reveal.className = "secondary";
  reveal.textContent = "Показать ответ";
  reveal.onclick = () => {
    const visible = $("solution").hidden;
    text("solution", "Правильный ответ — " + (keys?.[id] || "Загрузите ключ"));
    show("solution", visible);
    reveal.textContent = visible ? "Скрыть ответ" : "Показать ответ";
  };
  return reveal;
}

function hostControls(round, action, q) {
  const controls = $("controls");
  if (!round.start) {
    controls.append(button("Открыть вопрос · " + q.seconds + " с", () => change(current => {
      if (current.round.start || move(current.round).choice !== q.id) return;
      current.round.start = serverTimestamp();
      current.round.duration = q.seconds * 1000;
      return current;
    })));
    return;
  }
  if (action.claim) {
    controls.append(revealButton(q.id));
    const cost = q.points * (action.double ? 2 : 1);
    const bonus = q.points === 1000 ? 200 : 0;
    $("judge").append(
      button("Верно · +" + (cost + bonus), () => judge("correct")),
      button("Неверно · −" + cost, () => judge("wrong"), true),
      button("Нет ответа · −" + cost, () => judge("wrong"), true)
    );
    return;
  }
  const paused = Boolean(round.paused);
  controls.append(button(paused ? "Продолжить" : "Пауза", () => change(current => {
    const r = current.round;
    if (move(r).claim || Boolean(r.paused) !== paused) return;
    if (paused) {
      r.duration += now() - r.paused;
      delete r.paused;
    } else {
      if (!remaining(r, now())) return;
      r.paused = now();
    }
    return current;
  }), true));
  controls.append(button("+10 с", () => change(current => {
    const r = current.round;
    if (move(r).claim) return;
    r.duration = Math.max(r.duration, (r.paused ?? now()) - r.start) + 10000;
    return current;
  }), true));
  const timeout = button("Закрыть без баллов",
    () => judge("timeout"));
  timeout.id = "timeout";
  controls.append(timeout);
}

function tick() {
  if (game?.status === "final") {
    const seconds = Math.ceil(remaining(game.final, now()) / 1000);
    text("clock", seconds ? seconds + " с" : "Время вышло");
    show("judge", !seconds);
    return;
  }
  const round = game?.round;
  if (!round?.start) return;
  const action = move(round);
  const seconds = Math.ceil(remaining(round, now()) / 1000);
  const active = seconds > 0 && !round.paused && !action.claim;
  text("clock", action.claim ? "Устный ответ" : round.paused ? "Пауза · " + seconds + " с" : seconds + " с");
  show("buzz", active && Boolean(player(uid)) && !round.tried?.[uid]);
  if ($("timeout")) $("timeout").hidden = seconds > 0 || Boolean(round.paused);
}

$("buzz").onclick = () => perform(() => act("claim", uid));

function renderRound(round) {
  const action = move(round);
  const q = questions[action.choice];
  const activeUid = action.claim || (!q && round.chooser);
  const status = $("status");
  if (activeUid) {
    status.className = action.claim ? "speaking" : "choosing";
    text("status", (action.claim ? "Отвечает " : "Выбирает вопрос ") + player(activeUid)?.name);
    if (uid === activeUid) {
      const hint = document.createElement("span");
      hint.textContent = action.claim ? "Ваше слово! Ответьте вслух." : "Ваш ход. Выберите клетку.";
      status.append(hint);
    }
  } else {
    text("status", round.start ? "Вопрос" : "Вопрос выбран");
  }
  if (!q) {
    if (host && game.used) $("controls").append(button("Перейти к суперфиналу", () => {
      if (!confirm("Завершить основную игру и перейти к ставкам?")) return;
      const id = crypto.randomUUID();
      return change(current => beginFinal(current, id));
    }, true));
    return;
  }
  show("question", true);
  text("topic", q.category + " · " + q.points + " баллов" +
    (action.double ? " × 2" : "") + (q.points === 1000 ? " · Бонус +200 за верный ответ" : ""));
  show("picture", Boolean(q.image && round.start));
  if (q.image && round.start && $("picture").getAttribute("src") !== q.image) $("picture").src = q.image;
  text("prompt", round.start || host ? q.text : "Ждём, пока ведущий откроет вопрос.");
  text("clock", q.seconds + " с");
  show("solution", false);
  text("claim", !action.claim && round.tried?.[uid] ? "Вы уже отвечали на этот вопрос." : "");
  show("buzz", false);
  if (host) hostControls(round, action, q);
  if (action.claim === uid && !action.double && !game.doubled?.[uid]) {
    $("controls").append(button("Удвоить ставку ×2 · 1 раз за игру", () => act("double", true)));
  }
  tick();
}

function syncBets() {
  const active = uid && ["betting", "final"].includes(game?.status);
  const slot = active && Object.keys(game.players).find(n => game.players[n]?.uid === uid);
  const path = active && (host || slot) ? "cupBets/" + game.final.id + (host ? "" : "/" + slot) : "";
  if (path === betPath) return;
  stopBets?.();
  bets = undefined;
  betPath = path;
  if (path) {
    stopBets = onValue(ref(db, path), snap => {
      bets = snap.val();
      render();
    }, () => message("Не удалось загрузить ставку. Обновите страницу."));
  }
}

function renderBets() {
  const controls = $("controls");
  if (host) {
    const seats = Object.keys(game.players).filter(n => game.players[n]);
    const count = seats.filter(n => bets?.[n]).length;
    controls.textContent = "Ставки приняты · " + count + " из " + seats.length;
    if (count === seats.length) {
      controls.append(button("Открыть суперфинал · 60 с", () => change(current => {
        current.status = "final";
        current.final.start = serverTimestamp();
        current.final.duration = 60000;
        return current;
      })));
    }
    return;
  }
  const me = player(uid);
  if (!me) return;
  if (bets === undefined) return;
  if (bets !== null) {
    controls.textContent = "Ваша ставка принята · " + bets + " баллов";
    return;
  }
  const input = document.createElement("input");
  input.type = "number";
  input.min = 1;
  input.max = me.score > 0 ? me.score : 1000;
  input.placeholder = "Ставка от 1 до " + input.max;
  input.setAttribute("aria-label", input.placeholder);
  controls.append(input, button("Подтвердить ставку", () => {
    if (!input.value || !input.validity.valid) throw new Error(input.placeholder);
    return set(ref(db, betPath), input.valueAsNumber);
  }));
}

function renderFinal() {
  text("status", "Суперфинал");
  if (game.status === "betting") {
    renderBets();
    return;
  }
  show("question", true);
  show("picture", false);
  show("buzz", false);
  show("solution", false);
  text("topic", "Запишите ответ на бумаге и покажите ведущему по сигналу");
  text("prompt", finalQuestion);
  text("claim", host ? "" : bets ? "Ваша ставка · " + bets : "");
  if (host && bets) {
    $("judge").append(revealButton("final"));
    for (const [slot, p] of Object.entries(game.players)) {
      if (!p || game.final.results?.[slot] !== undefined) continue;
      const stake = bets[slot];
      const row = document.createElement("div");
      row.className = "bar";
      row.textContent = p.name + " · " + stake;
      row.append(
        button("Верно", () => change(current => gradeFinal(current, slot, stake, true))),
        button("Неверно", () => change(current => gradeFinal(current, slot, stake, false)), true)
      );
      $("judge").append(row);
    }
  }
  tick();
}

function playerControls(p) {
  const controls = document.createElement("details");
  controls.className = "player-controls";
  const menu = document.createElement("summary");
  menu.textContent = "Управление";
  controls.append(menu);
  controls.append(button("Изменить счёт", () => {
    const value = prompt("Новый счёт игрока «" + p.name + "» в баллах", String(p.score));
    if (value === null) return;
    const score = Number(value);
    if (!/^[+-]?\d+$/.test(value.trim()) || !Number.isSafeInteger(score)) {
      throw new Error("Введите целое число баллов.");
    }
    if (score === p.score) return;
    return change(current => {
      const target = Object.values(current.players || {}).find(item => item?.uid === p.uid);
      if (!target || target.score !== p.score) return;
      target.score = score;
      return current;
    });
  }, true));
  if (game.status === "lobby") {
    controls.append(button("Удалить из лобби", () => {
      if (!confirm("Удалить «" + p.name + "» из лобби? Место освободится.")) return;
      return change(current => {
        const slot = Object.keys(current.players || {}).find(key => current.players[key]?.uid === p.uid);
        if (current.status !== "lobby" || !slot) return;
        delete current.players[slot];
        return current;
      });
    }, true));
  }
  return controls;
}

function render() {
  if (!uid) return;
  const openingQuestion = !document.body.classList.contains("question-open") && move(game?.round).choice;
  document.body.dataset.phase = game?.status || "loading";
  document.body.classList.toggle("question-open", Boolean(move(game?.round).choice));
  if (openingQuestion) window.scrollTo(0, 0);
  text("role", host ? "Ведущий" : player(uid) ? "Вы · " + player(uid).name : "Игрок");
  text("keyStatus", validKeys(keys) ? "Ключ загружен" : "Выберите full-answers.json");
  text("reset", game ? "Новое лобби" : "Создать лобби");
  $("controls").replaceChildren();
  $("judge").replaceChildren();
  $("status").className = "";
  show("question", false);
  show("judge", true);
  show("credits", game?.status === "finished");
  show("board", game?.status === "playing");
  const scores = $("scores");
  scores.replaceChildren();
  const round = game?.round;
  const action = move(round);
  for (const p of players().sort((a, b) => b.score - a.score)) {
    const item = document.createElement("div");
    item.classList.toggle("mine", p.uid === uid);
    const name = document.createElement("span");
    name.textContent = p.name;
    const speaking = p.uid === action.claim;
    if (speaking || (!action.choice && p.uid === round?.chooser)) {
      item.classList.add(speaking ? "speaking" : "choosing");
      const label = document.createElement("small");
      label.textContent = speaking ? "Отвечает" : "Выбирает";
      name.append(label);
    }
    const points = document.createElement("strong");
    points.textContent = p.score;
    if (game.doubled?.[p.uid]) {
      const used = document.createElement("small");
      used.textContent = "×2 использовано";
      name.append(used);
    }
    item.append(name, points);
    if (host && ["lobby", "playing", "finished"].includes(game.status)) item.append(playerControls(p));
    scores.append(item);
  }
  const last = game?.last;
  text("last", last ? "Прошлый результат · " + last.name + " · " + signed(last.delta) + " · " + questions[last.choice].category : "");
  if (game === undefined) text("status", online ? "Сверяем состояние игры…" : "Нет связи. Ждём подключения…");
  else if (!game) text("status", host ? "Создайте лобби" : "Ждём, пока ведущий создаст лобби.");
  else if (game.status === "lobby") renderLobby();
  else if (game.status === "betting" || game.status === "final") renderFinal();
  else if (game.status === "finished") {
    const best = Math.max(...players().map(p => p.score));
    const winners = players().filter(p => p.score === best);
    text("status", "Игра завершена · " + (winners.length > 1 ? "Ничья" : "Победитель") +
      " — " + winners.map(p => p.name).join(", "));
  } else {
    if (lastRound !== game.round.id) {
      lastRound = game.round.id;
      message();
    }
    renderRound(game.round);
    renderBoard(game.round);
  }
  $("logout").disabled = busy;
  for (const b of $("room").querySelectorAll("button:not(.category button):not(#logout)")) {
    b.disabled = busy || !online || game === undefined;
  }
}

setInterval(tick, 200);
