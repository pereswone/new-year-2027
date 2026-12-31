import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, sendPasswordResetEmail, signInAnonymously, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getDatabase, ref, onValue, set, runTransaction
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";
import { firebaseConfig, adminUid } from "../config.js";
import { categories, questions } from "./questions.js";
import { teams, members, activeTeams, title, choice, start, grade, finish } from "./game.js?v=3";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);
const gameRef = ref(db, "teamGame");
const keysRef = ref(db, "cupKeys");

const host = new URLSearchParams(location.search).has("admin");
document.body.classList.toggle("host-view", host);
const $ = id => document.getElementById(id);
const show = (id, visible) => { $(id).hidden = !visible; };
const text = (id, value) => { $(id).textContent = value; };

const seat = () => Object.keys(game?.players || {}).find(key => game.players[key]?.uid === uid);
const signed = value => value > 0 ? "+" + value : String(value);
let game, keys, uid, online = false, busy = false;
let listeners = [];
let stopGame;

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
  if (uid && online) {
    stopGame = onValue(gameRef, snap => {
      game = snap.val();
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


show("adminLogin", host);
show("playerLogin", !host);
text("loginTitle", host ? "Вход для ведущего" : "Вход в игру");
text("switch", host ? "Вход для игрока" : "Вход для ведущего");
$("switch").href = host ? "./" : "?admin";

onAuthStateChanged(auth, user => {
  listeners.forEach(stop => stop());
  listeners = [];
  uid = undefined;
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
  if (!host && seat() && game.status !== "finished") {
    if (!confirm("После выхода вы потеряете доступ к своему месту. Выйти?")) return;
  }
  await signOut(auth);
  pendingName = "";
  $("name").value = "";
});

async function change(update) {
  const expected = game;
  const result = await runTransaction(gameRef, current => {
    if (current?.status !== expected?.status || current?.round !== expected?.round ||
        choice(current) !== choice(expected)) return;
    return update(current);
  }, { applyLocally: false });
  if (!result.committed) throw new Error("Состояние игры изменилось. Проверьте табло.");
}

async function join(team) {
  const name = pendingName.trim();
  if (!name) throw new Error("Введите имя.");
  const slot = team + (members(game, team).length + 1);
  const result = await runTransaction(ref(db, "teamGame/players/" + slot),
    current => current ? undefined : { name, uid }, { applyLocally: false });
  if (!result.committed) throw new Error("Это место уже заняли. Нажмите ещё раз.");
}

function renderTeams() {
  const scores = $("scores");
  scores.replaceChildren();
  for (const team of teams) {
    const group = members(game, team);
    const card = document.createElement("article");
    card.classList.toggle("active", game.turn === team);
    card.classList.toggle("mine", seat()?.[0] === team);
    const heading = document.createElement("h2");
    heading.textContent = title(game, team);
    const score = document.createElement("strong");
    score.textContent = game.scores?.[team] || 0;
    card.append(heading, score);
    for (const [slot, player] of group) {
      const row = document.createElement("p");
      row.textContent = player.name + (slot[1] === "1" ? " · капитан" : "");
      card.append(row);
    }
    if (game.status === "lobby" && !host && !seat()) {
      const joinButton = button("Войти в команду " + team, () => join(team));
      joinButton.disabled = group.length >= 5;
      if (group.length >= 5) joinButton.textContent = "Все места заняты";
      card.append(joinButton);
    }
    if (game.status === "lobby" && seat() === team + "1") {
      const field = document.createElement("input");
      field.value = game.names?.[team] || "";
      field.maxLength = 24;
      field.placeholder = "Название команды";
      field.setAttribute("aria-label", field.placeholder);
      card.append(field, button("Сохранить название", () => {
        if (!field.value.trim()) throw new Error("Введите название команды.");
        return set(ref(db, "teamGame/names/" + team), field.value.trim());
      }, true));
    }
    if (host && group.length && game.status !== "lobby") {
      card.append(button("Изменить счёт", () => {
        const old = game.scores?.[team] || 0;
        const value = prompt("Новый счёт команды «" + title(game, team) + "»", String(old));
        if (value === null) return;
        if (!/^[+-]?\d+$/.test(value.trim()) || !Number.isSafeInteger(Number(value))) {
          throw new Error("Введите целое число баллов.");
        }
        return change(current => {
          if ((current.scores?.[team] || 0) !== old) return;
          current.scores ??= {};
          current.scores[team] = Number(value);
          return current;
        });
      }, true));
    }
    scores.append(card);
  }
}

function renderLobby() {
  text("status", "Командное лобби");
  const controls = $("controls");
  if (host) {
    if (activeTeams(game).length < 2) {
      controls.textContent = "Для старта нужны хотя бы две команды.";
    } else if (!keys || !Object.keys(questions).every(id => keys[id])) {
      controls.textContent = "Загружаем ключ ответов…";
    } else {
      controls.append(button("Начать игру", () => {
        const id = crypto.randomUUID();
        return change(current => start(current, id));
      }));
    }
  } else if (seat()) {
    controls.textContent = seat()[1] === "1" ? "Вы капитан. Назовите свою команду." : "Ждём старта от ведущего.";
  } else {
    const field = document.createElement("input");
    field.placeholder = "Ваше имя";
    field.setAttribute("aria-label", field.placeholder);
    field.maxLength = 20;
    field.value = pendingName;
    field.oninput = () => { pendingName = field.value; };
    controls.append(field);
  }
}

const picker = $("categorySelect");
picker.onchange = () => {
  for (const row of $("grid").children) row.hidden = !host && row.dataset.category !== picker.value;
};

function renderBoard() {
  show("board", true);
  const selected = picker.value;
  picker.replaceChildren();
  const grid = $("grid");
  grid.replaceChildren();
  const canChoose = seat()?.[0] === game.turn;
  let left = 0;
  for (const category of categories) {
    const available = category.questions.filter(q => !game.used?.[q.id]);
    if (!available.length) continue;
    left += available.length;
    picker.add(new Option(category.name + " · " + available.length, category.name));
    const row = document.createElement("div");
    row.className = "category";
    row.dataset.category = category.name;
    const heading = document.createElement("strong");
    heading.textContent = category.name;
    row.append(heading);
    for (const q of available) {
      const id = game.round;
      const b = button(q.points, async () => {
        const result = await runTransaction(ref(db, "teamGame/picks/" + id),
          current => current === null ? q.id : undefined, { applyLocally: false });
        if (!result.committed) syncGame();
      });
      b.disabled = !canChoose;
      b.setAttribute("aria-label", category.name + " · " + q.points);
      row.append(b);
    }
    grid.append(row);
  }
  if ([...picker.options].some(o => o.value === selected)) picker.value = selected;
  picker.onchange();
  text("progress", "Выбор вопроса · осталось " + left);
}

function renderQuestion(q) {
  const team = title(game, game.turn);
  text("status", "Отвечает " + team);
  text("topic", q.category + " · " + q.points + " баллов");
  text("prompt", q.text);
  show("picture", Boolean(q.image));
  if (q.image) $("picture").src = q.image;
  if (game.answer) {
    text("solution", "Ответ — " + game.answer);
    show("solution", true);
  }
  if (!host || !keys?.[q.id]) return;
  const controls = $("controls");
  if (!game.answer) controls.append(button("Показать ответ", () => change(current => {
    current.answer = keys[q.id];
    return current;
  })));
  const decide = verdict => {
    const id = crypto.randomUUID();
    return change(current => {
      current.answer = keys[q.id];
      return grade(current, verdict, id);
    });
  };
  controls.append(
    button("Верно · +" + q.points, () => decide("correct")),
    button("Неверно · −" + q.points, () => decide("wrong"), true),
    button("Никто не ответил · 0", () => decide("pass"), true)
  );
}

function render() {
  if (!uid) return;
  const mine = seat();
  text("role", host ? "Ведущий" : mine ? game.players[mine].name + " · " + title(game, mine[0]) : "Игрок");
  $("controls").replaceChildren();
  $("scores").replaceChildren();
  show("board", false);
  show("picture", false);
  show("solution", false);
  text("prompt", "");
  text("topic", "");
  text("last", "");
  if (!game) {
    text("status", online ? "Подключаемся к лобби…" : "Нет связи. Ждём подключения…");
    return;
  }
  renderTeams();
  if (game.status === "lobby") renderLobby();
  if (game.status === "playing") {
    const q = questions[choice(game)];
    if (q) renderQuestion(q);
    else {
      text("status", "Выбирает " + title(game, game.turn));
      renderBoard();
    }
    if (host) $("controls").append(button("Завершить игру", () => {
      if (confirm("Завершить игру сейчас? Текущий счёт станет итоговым. Открытый вопрос не будет засчитан.")) {
        return change(finish);
      }
    }, true));
  }
  if (game.status === "finished") {
    const active = activeTeams(game);
    const best = Math.max(...active.map(t => game.scores?.[t] || 0));
    const leaders = active.filter(t => (game.scores?.[t] || 0) === best);
    text("status", (leaders.length > 1 ? "Ничья" : "Победитель") + " — " + leaders.map(t => title(game, t)).join(", "));
    if (host) $("controls").append(button("Новое лобби", () => {
      if (confirm("Сбросить счёт и состав команд?")) return change(() => ({ status: "lobby" }));
    }, true));
  }
  if (game.last && !choice(game)) {
    text("last", title(game, game.last.team) + " · " + signed(game.last.delta) + " · Ответ — " + game.last.answer);
  }
  for (const b of $("room").querySelectorAll("button")) {
    b.disabled ||= busy || !online;
  }
  $("logout").disabled = busy;
}
