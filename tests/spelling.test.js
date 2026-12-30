const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

// blankedSentence() masks only the first whole-word match, so a sentence that
// uses the answer twice would show the answer on screen.
function assertSingleOccurrence({ word, sentence }) {
  const matches = sentence.match(new RegExp(`\\b${word}\\b`, "gi")) || [];
  assert.equal(matches.length, 1, `"${sentence}" must contain "${word}" exactly once`);
}

function loadGame({ withAudio = false, rejectPlayback = false, hash = "", search = "" } = {}) {
  const audioInstances = [];
  const spoken = [];
  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.currentTime = 0;
      this.playCount = 0;
      this.pauseCount = 0;
      audioInstances.push(this);
    }

    play() {
      this.playCount += 1;
      return rejectPlayback ? Promise.reject(new Error("NotAllowedError")) : Promise.resolve();
    }

    pause() {
      this.pauseCount += 1;
    }
  }

  class FakeUtterance { constructor(text) { this.text = text; } }
  const fakeSpeech = { cancel() {}, speak(utterance) { spoken.push(utterance.text); } };
  const context = vm.createContext({
    console,
    ...(rejectPlayback ? { SpeechSynthesisUtterance: FakeUtterance, setTimeout } : {}),
    Math,
    Set,
    RegExp,
    window: {
      addEventListener: () => {},
      matchMedia: () => ({ matches: true }),
      scrollTo: () => {},
      ...(withAudio ? { Audio: FakeAudio } : {}),
      ...(rejectPlayback ? { speechSynthesis: fakeSpeech, SpeechSynthesisUtterance: FakeUtterance } : {}),
    },
    document: {
      addEventListener: () => {},
      activeElement: null,
      querySelector: () => null,
    },
    requestAnimationFrame: (callback) => callback(),
    URLSearchParams,
    location: { hash, search, pathname: "/" },
  });
  vm.runInContext(fs.readFileSync(path.join(root, "static", "words.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "static", "audio", "spelling", "manifest.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "static", "app.js"), "utf8"), context);
  return { game: context.dojo(), context, audioInstances, spoken };
}

test("every unique curriculum word has a nonempty recorded clip", () => {
  const { context } = loadGame();
  const banks = vm.runInContext("SPELLING_WORDS", context);
  const sightBanks = vm.runInContext("SIGHT_WORDS", context);
  const audio = vm.runInContext("SPELLING_AUDIO", context);
  const expected = [...new Set(
    [...Object.values(banks).flat(), ...Object.values(sightBanks).flat()].map(({ word }) => word)
  )].sort();

  assert.equal(audio.voice, "Samantha");
  assert.equal(audio.format, "opus");
  assert.deepEqual([...audio.words], expected);
  for (const word of expected) {
    const clip = path.join(root, audio.basePath.replace("/static/", "static/"), `${word}.${audio.format}`);
    assert.ok(fs.statSync(clip).size > 500, `missing or empty audio for ${word}`);
  }
});

test("hear the word plays only the current pre-rendered clip", () => {
  const { game, audioInstances } = loadGame({ withAudio: true });
  game.spellingCount = 1;
  game.startSpelling();

  assert.equal(audioInstances.length, 1);
  assert.match(audioInstances[0].src, new RegExp(`/samantha-v1/${game.currentWord.word}\\.opus$`));
  assert.equal(audioInstances[0].preload, "auto");
  game.speakWord();
  assert.equal(audioInstances[0].playCount, 1);
  assert.equal(game.statusMessage, "Playing the word aloud.");

  game.reset();
  assert.equal(audioInstances[0].pauseCount, 1);
});

test("a late playback rejection never speaks the next word aloud", async () => {
  const { game, spoken } = loadGame({ withAudio: true, rejectPlayback: true });
  game.spellingCount = 2;
  game.startSpelling();
  const first = game.currentWord.word;

  game.speakWord();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(spoken, [`${first}.`], "rejection during the round falls back to speech");

  game.speakWord();
  game.reset();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(spoken, [`${first}.`], "rejection after reset is ignored");
});

test("every grade has valid words and at least five examples per skill", () => {
  const { context } = loadGame();
  const banks = vm.runInContext("SPELLING_WORDS", context);
  const curricula = vm.runInContext("SPELLING_SKILLS", context);
  const sightBanks = vm.runInContext("SIGHT_WORDS", context);
  const allWords = [];
  const allSightWords = [];
  for (let grade = 1; grade <= 5; grade += 1) {
    const skillIds = new Set(curricula[grade].map(({ id }) => id));
    assert.ok(banks[grade].length >= 25);
    assert.equal(new Set(banks[grade].map(({ word }) => word)).size, banks[grade].length);
    for (const entry of banks[grade]) {
      assert.match(entry.word, /^[a-z]+$/);
      assert.ok(entry.clue.length > 5);
      assertSingleOccurrence(entry);
      assert.ok(skillIds.has(entry.skill), `unknown skill ${entry.skill} for ${entry.word}`);
      allWords.push(entry.word);
    }
    for (const skill of curricula[grade]) {
      assert.ok(skill.label.length > 3);
      assert.ok(skill.tip.length > 10);
      assert.ok(banks[grade].filter((entry) => entry.skill === skill.id).length >= 5);
    }
    assert.equal(sightBanks[grade].length, 10);
    for (const entry of sightBanks[grade]) {
      assert.match(entry.word, /^[a-z]+$/);
      assert.equal(entry.skill, "sight-words");
      assert.ok(Number.isInteger(entry.rank));
      assertSingleOccurrence(entry);
      allSightWords.push(entry.word);
    }
  }
  assert.equal(allWords.length, 130);
  assert.equal(Object.values(curricula).flat().length, 26);
  assert.equal(allSightWords.length, 50);
  assert.equal(new Set(allWords).size, allWords.length, "words should not repeat across grades");
  assert.equal(new Set(allSightWords).size, allSightWords.length, "sight words should not repeat across grades");
});

test("starting Word Rescue selects the requested number of unique words", () => {
  const { game } = loadGame();
  game.spellingGrade = 3;
  game.spellingCount = 5;
  game.startSpelling();

  assert.equal(game.view, "spelling-game");
  assert.equal(game.spellingWords.length, 5);
  assert.equal(new Set(game.spellingWords.map(({ word }) => word)).size, 5);
  assert.equal(game.maskedLetters().length, game.currentWord.word.length);
  assert.ok(game.maskedLetters().every((letter) => letter === "_"));
  assert.ok(new Set(game.spellingWords.map(({ skill }) => skill)).size > 1);
});

test("focused practice begins with five words from the selected skill", () => {
  const { game } = loadGame();
  game.spellingGrade = 4;
  game.spellingCount = 10;
  game.spellingFocus = "g4-roots";
  game.startSpelling();

  assert.ok(game.spellingWords.slice(0, 5).every(({ skill }) => skill === "g4-roots"));
  assert.ok(game.spellingWords.slice(5).every(({ skill }) => skill !== "g4-roots"));
  assert.equal(game.currentSkillLabel(), "Roots and prefixes");
  assert.match(game.currentSkillTip(), /roots/i);
});

test("sight-word focus produces a full sight-word session", () => {
  const { game, context } = loadGame();
  const sightBanks = vm.runInContext("SIGHT_WORDS", context);
  game.spellingGrade = 2;
  game.spellingCount = 10;
  game.spellingFocus = "sight-words";
  game.startSpelling();

  assert.equal(game.spellingWords.length, 10);
  assert.ok(game.spellingWords.every(({ skill }) => skill === "sight-words"));
  assert.equal(game.spellingWords.filter(({ rank }) => rank >= 12 && rank <= 21).length, 6);
  assert.equal(game.spellingWords.filter(({ rank }) => rank <= 11).length, 4);
  assert.equal(game.currentSkillLabel(), "Sight words");

  game.currentWord = sightBanks[1].find(({ word }) => word === "a");
  assert.equal(game.blankedSentence(), "_____ bird landed on the fence.");
});

test("the browser round rules match the shared replay fixtures", () => {
  const fixtures = JSON.parse(fs.readFileSync(path.join(root, "tests", "fixtures", "replay.json"), "utf8"));
  assert.ok(fixtures.length >= 10);
  for (const fixture of fixtures) {
    const { game } = loadGame();
    game.spellingCount = 1;
    game.startSpelling();
    // Point the round at the fixture word; Alpine state is plain data.
    game.currentWord = { word: fixture.word, skill: "test", clue: "", sentence: fixture.word };
    game.spellingWords = [game.currentWord];
    for (const guess of fixture.guesses) {
      if (guess.kind === "letter") game.guessLetter(guess.value);
      else {
        game.wholeWordGuess = guess.value;
        game.guessWholeWord();
      }
    }
    assert.deepEqual(
      { won: game.roundWon, done: game.roundDone, mistakes: game.mistakes },
      fixture.want,
      fixture.name
    );
    // The log the server will replay records every event the component
    // acted on, tagged, in order. Events the component ignored (repeats,
    // blanks, post-round) are absent, which the server also ignores.
    const acted = fixture.guesses
      .filter((g, i, all) => {
        if (g.kind === "word") return g.value.trim() !== "";
        return !all.slice(0, i).some((p) => p.kind === "letter" && p.value === g.value);
      })
      // Word guesses are logged as compared: trimmed and lower-cased.
      .map((g) => (g.kind === "word" ? { kind: "word", value: g.value.trim().toLowerCase() } : g));
    const logged = game.guessLog[0];
    assert.ok(logged.length <= acted.length, `${fixture.name}: log has extra events`);
    // JSON round-trip: the log lives in the vm realm, so prototypes differ.
    assert.equal(JSON.stringify(logged), JSON.stringify(acted.slice(0, logged.length)), `${fixture.name}: log order`);
  }
});

test("times-table mode keeps the count on a valid list", () => {
  const { game } = loadGame();
  assert.equal(game.count, 10);
  game.toggleOp("tables");
  assert.equal(JSON.stringify([...game.ops]), JSON.stringify(["tables"]));
  assert.equal(game.count, 12, "entering table mode picks a table count");
  game.count = 24;
  game.toggleOp("tables");
  assert.equal(game.ops.length, 0);
  assert.equal(game.count, 10, "leaving table mode returns to a sheet count");
  game.toggleOp("tables");
  game.toggleOp("mul");
  assert.equal(JSON.stringify([...game.ops]), JSON.stringify(["mul"]), "another operation replaces table mode");
  assert.equal(game.count, 10);
  game.table = 9;
  game.toggleOp("tables");
  assert.equal(game.sheetRequest().table, 9);
  assert.equal(game.sheetRequest().ordered, true);
});

test("a signed-in child starts at their own grade", () => {
  const { context } = loadGame();
  context.document.querySelector = (sel) => sel === "[data-child-id]" ? { dataset: { childId: "7", childNickname: "Nova", childGrade: "3" } } : null;
  const game = context.dojo();
  assert.equal(game.child.grade, 3);
  assert.equal(game.grade, 3);
  assert.equal(game.spellingGrade, 3);
  assert.ok(game.spellingSkillChoices().some((s) => s.id === "review"), "signed-in children get the review focus");
});

test("the paint mixin draws the mosaic and lays out pages deterministically", () => {
  const { context } = loadGame();
  vm.runInContext(fs.readFileSync(path.join(root, "static", "kata-svg.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "static", "kata.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "static", "paint.js"), "utf8"), context);
  const game = context.dojo();
  const mosaic = { size: 2, palette: ["#eee", "#f00"], cells: "0110", revealed: 2, total: 4, order: [3, 1, 0, 2] };
  const cells = game.mosaicCells(mosaic);
  assert.equal(cells.length, 4);
  assert.equal(JSON.stringify(cells.map((c) => c.shown)), JSON.stringify([false, true, false, true]));
  assert.equal(cells[1].color, "#f00");
  assert.equal(cells[3].color, "#eee");
  assert.equal(game.mosaicLabel(mosaic), "This week's mosaic, 2 of 4 tiles revealed");
  const a = game.regionShape(3, 14, 123);
  const b = game.regionShape(3, 14, 123);
  assert.equal(a.path, b.path, "layout is a pure function of the seed");
  assert.notEqual(a.path, game.regionShape(3, 14, 124).path);
  game.page = { regions: [{ idx: 0, filled: true, answer: "7", color: 1 }, { idx: 1, filled: true, answer: "7", color: 1 }, { idx: 2, filled: false, color: -1 }] };
  assert.equal(JSON.stringify(game.pageLegend().map((l) => l.answer)), JSON.stringify(["7"]));
  assert.equal(game.regionColor(game.page.regions[1]), game.pageLegend()[0].color);
  assert.equal(game.regionColor(game.page.regions[2]), "");
  // Colors come from the server's per-answer index, so solving more never recolors.
  const before = game.regionColor(game.page.regions[0]);
  game.page.regions[2] = { idx: 2, filled: true, answer: "12", color: 0 };
  assert.equal(game.regionColor(game.page.regions[0]), before);
  assert.notEqual(game.regionColor(game.page.regions[2]), before);
  game.child = null;
  game.startCooldown();
  assert.notEqual(game.view, "cooldown", "anonymous play never enters cooldown");
  game.pageSelected = 1;
  game.page = { seed: 5, total: 3, regions: [{ idx: 0, prompt: "3 + 4", filled: true, answer: "7" }, { idx: 1, prompt: "<b>", filled: false }, { idx: 2, prompt: "9 - 2", filled: false }] };
  const svg = game.pageSVG();
  assert.match(svg, /role="group" aria-label="Color by number page"/);
  assert.equal(new Set([...svg.matchAll(/data-region="(\d+)"/g)].map((m) => m[1])).size, 3);
  assert.match(svg, /aria-pressed="true"/);
  assert.ok(svg.includes("&lt;b&gt;") && !svg.includes("<b>"), "prompts are escaped");
  // Cooldown painting only honours strict hex colors.
  game.cooldown = { seed: 5, palette: "tide", regions: 20, colors: Array(20).fill("") };
  game.cooldown.colors[0] = "#ef476f";
  assert.match(game.cooldownSVG(), /#ef476f/);
});

test("the battle mixin ignores responses for a battle that is no longer on screen", async () => {
  const { context } = loadGame();
  vm.runInContext(fs.readFileSync(path.join(root, "static", "kata-svg.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "static", "kata.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "static", "battle.js"), "utf8"), context);
  const game = context.dojo();
  assert.equal(game.canBattle(), false, "anonymous children never battle");
  assert.equal(JSON.stringify(game.hearts(3)), JSON.stringify([true, true, true, false, false]));
  game.battleId = "battle-a";
  game.battle = { turn: 2, done: false, child: {}, opponent: {} };
  game.battleAnswer = "cat";
  let resolve;
  game.post = () => new Promise((r) => { resolve = r; });
  const pending = game.submitBattleAnswer();
  // The child leaves before the answer comes back.
  game.battleId = "";
  game.battle = null;
  resolve({ turn: 3, done: true, won: true, child: {}, opponent: {}, log: [] });
  await pending;
  assert.equal(game.battle, null, "a stale response must not resurrect the battle");
  assert.equal(game.battleBusy, true, "busy flag belongs to the abandoned battle and is left alone");
  game.leaveBattle();
  assert.equal(game.battleBusy, false, "leaving hands the buttons back");
});

test("starting a battle persists the pending id so a retry reuses it", async () => {
  const { context } = loadGame();
  const store = {};
  context.sessionStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } };
  vm.runInContext(fs.readFileSync(path.join(root, "static", "kata-svg.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "static", "kata.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "static", "battle.js"), "utf8"), context);
  const game = context.dojo();
  game.child = { id: 1, nickname: "Nova", grade: 2 };
  const ids = [];
  game.post = async (url, body) => { ids.push(body.battle_id); throw new Error("network"); }; // no status: dropped
  game.loadBattleCredits = async () => {};
  await game.startBattle("g2-endings");
  assert.equal(game.battleBusy, false);
  assert.ok(game.hasPendingBattle(), "a failed start leaves the pending id in place");
  await game.startBattle("g2-vowel-teams");
  assert.equal(ids[0], ids[1], "the retry reuses the same battle id");
  game.post = async () => ({ done: true, won: true, turn: 1, child: {}, opponent: {}, log: [] });
  await game.startBattle();
  assert.equal(game.hasPendingBattle(), false, "a finished battle clears the pending id");
  game.post = async () => { const e = new Error("no credit"); e.status = 409; throw e; };
  await game.startBattle("g2-endings");
  assert.equal(game.hasPendingBattle(), false, "a refusal clears the pending id so Resume cannot get stuck");
  // Pending battles are scoped per child.
  game.setPendingBattle({ id: "abc", creature: "g2-endings" });
  game.child = { id: 2, nickname: "Max", grade: 1 };
  assert.equal(game.hasPendingBattle(), false, "another child does not inherit a pending battle");
  game.child = { id: 1, nickname: "Nova", grade: 2 };
  assert.equal(game.hasPendingBattle(), true);
  game.setPendingBattle(null);
  // Overlapping starts: the second call is rejected while busy.
  let calls = 0;
  game.post = () => { calls += 1; return new Promise(() => {}); };
  game.startBattle("g2-endings");
  game.startBattle("g2-endings");
  assert.equal(calls, 1, "a start while busy spends nothing");
});

test("the kata mixin is merged and renders deterministic creatures", () => {
  const { context } = loadGame();
  vm.runInContext(fs.readFileSync(path.join(root, "static", "kata-svg.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "static", "kata.js"), "utf8"), context);
  const game = context.dojo();
  assert.equal(typeof game.openKata, "function");
  const entry = { id: "g1-blends", name: "Brindle", seed: 3, palette: "meadow", regions: 20, fills: 7, state: "seen", kind: "spelling", grade: 1, focus: "g1-blends" };
  const svg = game.kataSVG(entry, 96);
  assert.match(svg, /role="img"/);
  assert.match(svg, /aria-label="Brindle, 7 of 20 regions colored"/);
  assert.equal(svg, game.kataSVG(entry, 96), "same seed, same picture");
  assert.equal(game.kataName({ ...entry, state: "unknown" }), "???");
  assert.equal(game.kataStateLabel(entry), "7 of 20 colored");
  game.trainHere({ kind: "math", focus: "mul", grade: 3 });
  assert.equal(game.subject, "math");
  assert.deepEqual([...game.ops], ["mul"]);
  assert.equal(game.grade, 3);
});

test("anonymous play never calls the round endpoints and keeps no log server could use", () => {
  const { game, context } = loadGame();
  let fetched = false;
  context.fetch = () => { fetched = true; return Promise.reject(new Error("no")); };
  game.spellingCount = 5;
  game.startSpelling();
  assert.equal(game.child, null);
  assert.equal(game.roundId, "");
  assert.equal(game.guessLog.length, 5);
  assert.equal(fetched, false);
});

test("guessing every distinct letter rescues a word", () => {
  const { game } = loadGame();
  game.spellingCount = 1;
  game.startSpelling();

  const letters = new Set(game.currentWord.word.toUpperCase());
  for (const letter of letters) game.guessLetter(letter);

  assert.equal(game.roundDone, true);
  assert.equal(game.roundWon, true);
  assert.equal(game.spellingScore, 1);
  assert.deepEqual(game.maskedLetters().join(""), game.currentWord.word.toUpperCase());
});

test("six incorrect letters ends the round and reveals the answer", () => {
  const { game } = loadGame();
  game.spellingCount = 1;
  game.startSpelling();

  const answer = game.currentWord.word.toUpperCase();
  const wrongLetters = game.alphabet.filter((letter) => !answer.includes(letter)).slice(0, 6);
  for (const letter of wrongLetters) game.guessLetter(letter);

  assert.equal(game.triesLeft(), 0);
  assert.equal(game.roundDone, true);
  assert.equal(game.roundWon, false);
  assert.deepEqual(game.maskedLetters().join(""), answer);
});

test("whole-word guesses cost one try or rescue the word", () => {
  const { game } = loadGame();
  game.spellingCount = 1;
  game.startSpelling();

  game.wholeWordGuess = "nottherightword";
  game.guessWholeWord();
  assert.equal(game.mistakes, 1);
  assert.equal(game.roundDone, false);

  game.wholeWordGuess = game.currentWord.word.toUpperCase();
  game.guessWholeWord();
  assert.equal(game.roundDone, true);
  assert.equal(game.roundWon, true);
  game.nextSpellingWord();
  assert.equal(game.view, "spelling-results");
});

test("a URL hash opens the dojo on the recommended math mode", () => {
  const { game } = loadGame({ hash: "#math/frac" });
  assert.equal(game.subject, "math");
  assert.equal(game.ops.join(","), "frac");
  const spelling = loadGame({ hash: "#spelling" }).game;
  assert.equal(spelling.subject, "spelling");
  const unknown = loadGame({ hash: "#math/geometry" }).game;
  assert.equal(unknown.ops.join(","), "addsub", "unknown modes keep the default");
  const junk = loadGame({ hash: "#<script>" }).game;
  assert.equal(junk.subject, "math");
  assert.equal(junk.hashStart, false, "junk must not start anything");
  const tables = loadGame({ hash: "#math/tables" }).game;
  assert.equal(tables.hashStart && tables.hashTables, true, "a tables link opens the table picker");
  assert.equal(game.hashStart, true, "a known op starts the round on init");
});

test("home resets grade and round length to the profile after training another grade", () => {
  const { game } = loadGame();
  game.child = { id: 1, nickname: "Nova", grade: 2, round: 10 };
  game.grade = 5;
  game.spellingGrade = 5;
  game.count = 12;
  game.reset();
  assert.equal(game.grade, 2);
  assert.equal(game.spellingGrade, 2);
  assert.equal(game.count, 10);
  assert.equal(game.view, "home");
});

test("the number pad builds one answer at a time and finishes on the first blank", async () => {
  const { game } = loadGame();
  game.questions = [{ prompt: "1 + 1", op: "addsub" }, { prompt: "1/2 + 1/4", op: "frac" }, { prompt: "2 + 2", op: "addsub" }];
  game.answers = ["", "", ""];
  game.qIndex = 0;
  game.view = "math-play";
  let graded = 0;
  game.submitSheet = async () => { graded += 1; };
  game.padPress("1"); game.padPress("2");
  assert.equal(game.answers[0], "12");
  game.padDelete();
  assert.equal(game.answers[0], "1");
  await game.padGo();
  assert.equal(game.qIndex, 1, "a typed answer advances");
  game.padPress("/");
  assert.equal(game.answers[1], "", "a fraction bar cannot start an answer");
  game.padPress("3"); game.padPress("/"); game.padPress("/"); game.padPress("4");
  assert.equal(game.answers[1], "3/4", "only one fraction bar");
  await game.skipQuestion();
  assert.equal(game.qIndex, 2);
  await game.padGo();
  assert.equal(graded, 0, "an empty answer does not finish");
  game.padPress("4");
  await game.padGo();
  assert.equal(graded, 1, "the last answered question grades the round");
  game.answers = ["", "3/4", "4"]; game.qIndex = 2; game.revisited = false;
  await game.padGo();
  assert.equal(game.qIndex, 0, "finishing with a blank returns to the first blank instead of grading");
  assert.equal(graded, 1);
  await game.skipQuestion(); await game.skipQuestion();
  assert.equal(game.qIndex, 2);
  await game.padGo();
  assert.equal(graded, 2, "a second Finish grades even with a blank, so nobody is trapped");
  for (let i = 0; i < 12; i += 1) game.padPress("9");
  assert.equal(game.answers[game.qIndex].length, 7, "answers are capped");
});

test("a round that finishes loading after Home is dropped, and Enter on a button is not a pad key", async () => {
  const { game, context } = loadGame();
  game.child = null;
  let resolve;
  game.post = () => new Promise((r) => { resolve = r; });
  const started = game.startSheet();
  game.reset();
  resolve({ id: "s1", questions: [{ prompt: "1 + 1", op: "addsub" }] });
  await started;
  assert.equal(game.view, "home", "a late start must not reopen play");
  assert.equal(game.questions.length, 0);
  assert.equal(game.busy, false);

  game.questions = [{ prompt: "1 + 1", op: "addsub" }]; game.answers = [""]; game.qIndex = 0; game.view = "math-play";
  const events = [];
  const key = (k, tag) => { context.document.activeElement = { tagName: tag }; const e = { key: k, preventDefault() { events.push(k); } }; game.mathKey(e); };
  key("5", "BODY");
  assert.equal(game.answers[0], "5");
  key("Enter", "BUTTON");
  assert.deepEqual(events.map(String), ["5"], "Enter on a focused button is left to the button");
  key("7", "INPUT");
  assert.equal(game.answers[0], "5", "typing in a text field is not the pad");
  key("7", "BUTTON");
  assert.equal(game.answers[0], "57", "digits still type while a pad button holds focus");
});

test("a spelling round that finishes loading after Home is dropped", async () => {
  const { game } = loadGame();
  game.child = { id: 1, nickname: "Nova", grade: 2, round: 10 };
  let resolve;
  game.post = () => new Promise((r) => { resolve = r; });
  const started = game.startSpelling();
  game.reset();
  resolve({ words: [{ word: "cat", clue: "pet", sentence: "The ___ sat." }] });
  await started;
  assert.equal(game.view, "home");
  assert.equal(game.roundId, "", "the stale round id is never adopted");
  assert.equal(game.busy, false);
});

test("the typing step owns the keyboard and closes on the next word", () => {
  const { game, context } = loadGame();
  game.spellingWords = [{ word: "cat", clue: "pet", sentence: "The cat sat.", skill: "g1-short-vowels" }, { word: "dog", clue: "pet", sentence: "The dog ran.", skill: "g1-short-vowels" }];
  game.guessLog = [[], []];
  game.spellingRound = 0;
  game.view = "spelling-game";
  game.loadSpellingWord();
  context.document.activeElement = { tagName: "BUTTON" };
  game.showWholeWord = true;
  game.handleKey({ key: "c" });
  assert.equal(game.guessedLetters.join(","), "", "typing while the word field is open is not a letter guess");
  game.showWholeWord = false;
  game.handleKey({ key: "c" });
  assert.equal(game.guessedLetters.join(","), "C");
  game.showWholeWord = true;
  game.spellingRound = 1;
  game.loadSpellingWord();
  assert.equal(game.showWholeWord, false, "each word starts on the tiles");
});

test("the buddy suggests the next quest and speaks in its design's vibe", async () => {
  const { game } = loadGame();
  game.child = { id: 1, nickname: "Nova", grade: 3, round: 10 };
  game.kata = { entries: [{ id: "math-mul-g3", state: "seen", fills: 3, regions: 17, kind: "math" }], review_due: 0 };
  game.quests = { quests: [{ id: 1, idx: 0, kind: "math", focus: "frac", grade: 2, label: "Fractions", done: true }, { id: 2, idx: 1, kind: "spelling", focus: "review", grade: 2, label: "Words I keep missing", done: false }, { id: 3, idx: 2, kind: "math", focus: "tables", table: 7, grade: 2, label: "Times tables: 7s", done: false }], all_done: false };
  assert.equal(game.nextQuest().id, 2);
  assert.equal(game.questState(game.quests.quests[0]), "done");
  assert.equal(game.questState(game.quests.quests[1]), "now");
  assert.equal(game.questState(game.quests.quests[2]), "locked");
  assert.ok(game.buddySays().toLowerCase().includes("words i keep missing"), game.buddySays());
  game.quests.all_done = true;
  assert.ok(/all three/i.test(game.buddySays()));
  assert.ok(game.buddyReacts(100).length > 0 && game.buddyReacts(10) !== game.buddyReacts(100));
  // Only the glowing quest starts; a locked one is refused.
  game.quests.all_done = false;
  game.loadQuests = async () => true; // the trail on screen is current
  let started = null;
  game.pickTable = async (n) => { started = { table: n, grade: game.grade }; };
  await game.startQuest(game.quests.quests[2]);
  assert.equal(started, null, "a locked quest must not start");
  let spelled = null;
  game.pickSpelling = async (f) => { spelled = f; game.quests.quests[1].done = true; };
  game.grade = 5;
  await game.startQuest(game.quests.quests[1]);
  assert.equal(spelled, "review");
  assert.equal(game.grade, 2, "a quest runs at the grade it was picked at, even after a regrade");
  await game.startQuest(game.quests.quests[2]);
  assert.equal(started.table, 7, "the next quest unlocks once the one before is done");
  // A finish that lands after Home still refreshes the quests.
  let reloads = 0;
  game.loadQuests = async () => { reloads += 1; };
  game.roundId = "r1"; game.answers = ["1"]; game.questions = [{ prompt: "1 + 0" }]; game.busy = false;
  let resolve;
  game.post = () => new Promise((r) => { resolve = r; });
  const finishing = game.submitSheet();
  game.reset();
  resolve({ results: [], score: 1, total: 1, percent: 100, reward: {} });
  await finishing;
  assert.equal(reloads, 1, "quests reload after a late finish");
  assert.equal(game.view, "home");
});

// questFetch stubs GET /api/quests/today; each call waits for its own reply.
function questFetch(context) {
  const replies = [];
  context.fetch = () => new Promise((resolve) => {
    replies.push((data, ok = true) => resolve({ ok, json: async () => data }));
  });
  return replies;
}

const questDay = (day, ...quests) => ({ day, quests, all_done: quests.every((q) => q.done) });

test("tapping a quest from yesterday shows today's quests instead of starting it", async () => {
  const { game, context } = loadGame();
  game.child = { id: 1, nickname: "Nova", grade: 3, round: 10 };
  const old = { id: 1, idx: 0, kind: "math", focus: "frac", grade: 3, label: "Fractions", done: false };
  game.quests = questDay("2026-09-28", old);
  const replies = questFetch(context);
  let started = 0;
  game.pickMath = async () => { started += 1; };
  const tap = game.startQuest(old);
  assert.equal(game.busy, true, "a second tap is ignored while the trail is checked");
  replies[0](questDay("2026-09-29", { ...old, id: 4, focus: "mul" }));
  await tap;
  assert.equal(started, 0);
  assert.equal(game.quests.day, "2026-09-29");
  assert.ok(game.error);
  assert.equal(game.busy, false);
});

test("a quest starts with what the server offers now, and not after the child left", async () => {
  const { game, context } = loadGame();
  game.child = { id: 1, nickname: "Nova", grade: 3, round: 10 };
  const q = { id: 2, idx: 1, kind: "spelling", focus: "review", grade: 3, label: "Words I keep missing", done: false };
  game.quests = questDay("2026-09-28", q);
  const replies = questFetch(context);
  const started = [];
  game.pickSpelling = async (focus) => { started.push(focus); };
  let tap = game.startQuest(q);
  replies[0](questDay("2026-09-28", { ...q, focus: "mixed" }));
  await tap;
  assert.deepEqual(started, ["mixed"]);
  tap = game.startQuest(game.quests.quests[0]);
  game.openSpelling();
  replies[1](questDay("2026-09-28", q));
  await tap;
  assert.deepEqual(started, ["mixed"], "a late reply must not start a round on another screen");
  assert.equal(game.busy, false);
});

test("leaving Home drops a quest round that is still loading", async () => {
  for (const [kind, focus, leave, view] of [["math", "mul", "openSpelling", "spelling-pick"], ["spelling", "mixed", "openMath", "math-pick"], ["math", "mul", "openPlay", "play-pick"], ["math", "mul", "openTables", "tables-pick"]]) {
    const { game } = loadGame();
    game.child = { id: 1, nickname: "Nova", grade: 3, round: 10 };
    const q = { id: 1, idx: 0, kind, focus, grade: 2, label: "Quest", done: false }; // picked before a regrade
    game.quests = questDay("2026-09-28", q);
    game.loadQuests = async () => true;
    let reply;
    const posted = new Promise((sent) => {
      game.post = () => { sent(); return new Promise((resolve) => { reply = resolve; }); };
    });
    const tap = game.startQuest(q);
    await posted;
    game[leave]();
    assert.equal(game.busy, false);
    reply({ round_id: "r1", sheet_id: "s1", questions: [{ prompt: "1 × 2" }], words: [{ word: "cat", sentence: "The cat sat.", clue: "pet" }] });
    await tap;
    assert.equal(game.view, view, `${leave} must stay on screen`);
    assert.deepEqual([game.grade, game.spellingGrade], [3, 3], "the quest's grade must not carry over");
  }
});

test("a slow older quest reply cannot reopen a finished quest", async () => {
  const { game, context } = loadGame();
  const q = { id: 1, idx: 0, kind: "math", focus: "mul", grade: 3, label: "Multiply mix", done: false };
  const replies = questFetch(context);
  const older = game.loadQuests();
  const newer = game.loadQuests();
  replies[1](questDay("2026-09-28", { ...q, done: true }));
  assert.equal(await newer, true);
  replies[0](questDay("2026-09-28", q));
  assert.equal(await older, false);
  assert.equal(game.quests.quests[0].done, true);
  const failing = game.loadQuests();
  const latest = game.loadQuests();
  replies[3](questDay("2026-09-28", { ...q, done: true }));
  await latest;
  replies[2]({ error: "old failure" }, false);
  await failing;
  assert.equal(game.questsError, "", "an old failure must not show over a newer reply");
});

test("Home reloads quests when the page becomes visible again", () => {
  const { game, context } = loadGame();
  const listeners = {};
  context.window.addEventListener = () => {};
  context.document.addEventListener = (name, fn) => { listeners[name] = fn; };
  game.child = { id: 1, nickname: "Nova", grade: 3, round: 10 };
  let loads = 0;
  game.loadQuests = async () => { loads += 1; };
  game.init();
  assert.equal(loads, 1);
  context.document.visibilityState = "hidden";
  listeners.visibilitychange();
  assert.equal(loads, 1);
  context.document.visibilityState = "visible";
  listeners.visibilitychange();
  assert.equal(loads, 2);
  game.view = "math-play";
  listeners.visibilitychange();
  assert.equal(loads, 2, "a round in progress is left alone");
});

test("a times-table quest plays the full table even when Beginner is selected", async () => {
  const { game } = loadGame();
  game.child = { id: 1, nickname: "Nova", grade: 3, round: 10 };
  const q = { id: 1, idx: 0, kind: "math", focus: "tables", table: 7, grade: 3, label: "Times tables: 7s", done: false };
  game.quests = questDay("2026-09-28", q);
  game.loadQuests = async () => true;
  game.tableBeginner = true;
  game.tableOrdered = false;
  let sent;
  game.post = async (url, body) => { sent = body; return { sheet_id: "s1", questions: [{ prompt: "1 × 7" }] }; };
  await game.startQuest(q);
  assert.equal(sent.count, 12);
  assert.equal(sent.ordered, true);
  assert.equal("table_mode" in sent, false);
});

test("beginner and full normalize table counts independently of other math", async () => {
  const { game } = loadGame();
  assert.equal(game.tableOrdered, true);
  assert.equal(game.tableBeginner, false);
  game.openTables();
  game.error = "try again";
  game.setTableMode(true);
  assert.equal(game.view, "tables-pick");
  assert.equal(game.error, "");
  game.post = async () => ({ questions: [] });
  await game.pickTable(7);
  assert.equal(game.count, 4);
  assert.deepEqual([...game.countChoices()], [4]);
  assert.equal(game.sheetRequest().table_mode, "beginner");
  game.setTableMode(false);
  assert.equal(game.activeBeginner, true);
  assert.equal(game.count, 12);
  assert.deepEqual([...game.countChoices()], [12, 24]);
  assert.equal("table_mode" in game.sheetRequest(), false);
  game.count = 24;
  game.setTableMode(true);
  assert.equal(game.count, 4);
  game.reset();
  assert.equal(game.activeBeginner, false);
  assert.equal(game.tableBeginner, true);
  const requests = [];
  game.post = async (_, body) => { requests.push(body); return { questions: [] }; };
  for (const op of ["mul", "addsub", "div", "frac"]) await game.pickMath(op);
  await game.surpriseMath();
  for (const body of requests) {
    assert.equal(body.count, 10);
    assert.equal("table_mode" in body, false);
  }
  game.openTables();
  assert.equal(game.tableBeginner, true);
});

test("both math starts repeat beginner and step up with the same grade, table and order", async () => {
  for (const signedIn of [false, true]) {
    const { game } = loadGame();
    if (signedIn) game.child = { id: 1, grade: 3 };
    game.grade = 3;
    game.setTableMode(true);
    game.tableOrdered = false;
    const requests = [];
    game.post = async (url, body) => {
      requests.push({ url, ...JSON.parse(JSON.stringify(body)) });
      return { id: "sheet", sheet_id: "sheet", questions: [] };
    };
    await game.pickTable(7);
    game.view = "math-results";
    await game.startSheet();
    game.view = "math-results";
    await game.startFullTable();
    assert.equal(requests.length, 3);
    for (const [i, { url, kind, round_id, ...body }] of requests.entries()) {
      assert.equal(url, signedIn ? "/api/round/start" : "/api/sheet");
      assert.equal(kind, signedIn ? "math" : undefined);
      assert.equal(Boolean(round_id), signedIn);
      assert.deepEqual(body, {
        ops: ["tables"], grade: 3, table: 7, ordered: false,
        ...(i < 2 ? { count: 4, table_mode: "beginner" } : { count: 12 }),
      });
    }
    if (signedIn) assert.equal(new Set(requests.map((r) => r.round_id)).size, 3);
    assert.equal(game.view, "math-play");
    assert.equal(game.activeBeginner, false);
    assert.equal(game.tableBeginner, false);
  }
});

test("a failed step up restores only the results that requested it", async () => {
  const { game } = loadGame();
  Object.assign(game, { view: "math-results", ops: ["tables"], count: 4, tableBeginner: true, activeBeginner: true });
  let fail;
  game.post = () => new Promise((_, reject) => { fail = reject; });
  const first = game.startFullTable();
  fail(new Error("offline"));
  await first;
  assert.equal(game.error, "offline");
  assert.equal(game.count, 4);
  assert.equal(game.tableBeginner, true);
  assert.equal(game.activeBeginner, true);
  const retry = game.startFullTable();
  game.reset();
  game.post = async () => ({ questions: [] });
  await game.pickTable(8);
  game.view = "math-results";
  fail(new Error("stale"));
  await retry;
  assert.equal(game.tableBeginner, false);
  assert.equal(game.count, 12);
  assert.equal(game.error, "");
});

test("double taps and late replies cannot change the selected table or reopen play", async () => {
  const { game } = loadGame();
  game.openTables();
  game.setTableMode(true);
  let resolve;
  let starts = 0;
  game.post = () => new Promise((done) => { starts++; resolve = done; });
  const pending = game.pickTable(7);
  await game.pickTable(8);
  game.setTableMode(false);
  assert.equal(starts, 1);
  assert.equal(game.table, 7);
  assert.equal(game.tableBeginner, true);
  game.openMath();
  resolve({ questions: [] });
  await pending;
  assert.equal(game.view, "math-pick");
  assert.equal(game.activeBeginner, false);
  game.openTables();
  const late = game.pickTable(7);
  game.reset();
  resolve({ questions: [] });
  await late;
  assert.equal(game.view, "home");
  assert.equal(game.activeBeginner, false);
});

test("table entry links consume only their mode and hash and never start a round", () => {
  for (const [suffix, beginner, invalid] of [
    ["", false, false], ["&table_mode=full", false, false], ["&table_mode=beginner", true, false],
    ["&table_mode=beginer", false, true], ["&table_mode=", false, true],
    ["&table_mode=beginner&table_mode=beginner", false, true],
  ]) {
    const { game, context } = loadGame({ hash: "#math/tables", search: "?a=1&a=2" + suffix });
    let replaced;
    context.window.history = { replaceState: (_, __, url) => { replaced = url; } };
    game.startSheet = () => assert.fail("auto-start");
    game.init();
    assert.equal(replaced, "/?a=1&a=2");
    assert.equal(game.view, "tables-pick");
    assert.equal(game.tableBeginner, beginner);
    assert.equal(game.error, invalid ? "That times-table link wasn't recognized. Choose a mode to start." : "");
  }
  for (const hash of ["", "#math/frac", "#math/tables,mul", "#spelling"]) {
    const { game, context } = loadGame({ hash, search: "?table_mode=beginner" });
    let replaced;
    context.window.history = { replaceState: (_, __, url) => { replaced = url; } };
    game.startSheet = () => {};
    game.init();
    assert.equal(game.tableBeginner, false);
    assert.equal(replaced, hash ? "/?table_mode=beginner" : undefined);
  }
});

test("a late grade cannot replace another screen or report its error there", async () => {
  for (const failed of [false, true]) {
    const { game } = loadGame();
    game.view = "math-play";
    let finish;
    game.post = () => new Promise((resolve, reject) => {
      finish = () => failed ? reject(new Error("late")) : resolve({ score: 4, total: 4, percent: 100 });
    });
    const pending = game.submitSheet();
    game.view = "kata-index";
    finish();
    await pending;
    assert.equal(game.view, "kata-index");
    assert.equal(game.error, "");
    assert.equal(game.report.total, 0);
  }
});
