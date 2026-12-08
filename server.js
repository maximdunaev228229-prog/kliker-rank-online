
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const http = require("http");
const WebSocket = require("ws");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: "20kb" }));
app.use(express.static(__dirname));

if (!process.env.SUPABASE_URL ||
    !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error("Не заданы ключи Supabase в Render Environment");
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const SEASON = 1;
const MATCH_COUNT = 5;
const MATCH_SECONDS = 30;
const MAX_CLICKS_PER_SECOND = 8;

const ranks = [
  ["Дерево", 500],
  ["Бронза", 675],
  ["Серебро", 750],
  ["Железо", 1000],
  ["Орёл", 1500],
  ["Феникс", 2000],
  ["Чемпион", 2500],
  ["Мастер", 3000],
  ["Безумный", 5000],
  ["Легенда", 10000],
  ["Мифический", 15000],
  ["Бессмертный", 20000],
  ["Титан", 30000],
  ["Бог кликов", 40000],
  ["Повелитель", 50000]
];

function getRank(clicks) {
  let result = "Дерево";
  for (const rank of ranks) {
    if (clicks >= rank[1]) result = rank[0];
  }
  return result;
}

function validId(id) {
  return typeof id === "string" &&
    id.length > 0 &&
    id.length <= 80;
}

function safeName(value) {
  return String(value || "Игрок").trim().slice(0, 18) || "Игрок";
}

async function getPlayer(id, nickname) {
  const found = await supabase
    .from("players")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (found.error) throw found.error;
  if (found.data) return found.data;

  const created = await supabase
    .from("players")
    .insert({
      id,
      nickname: safeName(nickname),
      clicks: 0,
      tokens: 0,
      rank: "Дерево",
      season_clicks: 0,
      season_rank: "Дерево",
      calibration_completed: false,
      season_number: SEASON
    })
    .select("*")
    .single();

  if (created.error) throw created.error;
  return created.data;
}

// АНТИЧИТ
const violationWindows = new Map();

async function registerRateViolation(id) {
  const now = Date.now();
  let entry = violationWindows.get(id);

  if (!entry || now - entry.startedAt > 10000) {
    entry = {
      count: 0,
      startedAt: now,
      lastPenaltyAt: 0
    };
  }

  entry.count++;

  if (entry.count < 3) {
    violationWindows.set(id, entry);
    return {
      confirmed: false,
      attempts: entry.count
    };
  }

  if (now - entry.lastPenaltyAt < 600000) {
    violationWindows.set(id, entry);
    return {
      confirmed: false,
      cooldown: true
    };
  }

  entry.count = 0;
  entry.startedAt = now;
  entry.lastPenaltyAt = now;
  violationWindows.set(id, entry);

  const { data, error } = await supabase.rpc(
    "record_anticheat_violation",
    { p_player_id: id }
  );

  if (error) throw error;

  return {
    confirmed: true,
    result: data
  };
}

app.get("/api/status", (req, res) => {
  res.json({
    online: true,
    version: "1.3",
    season: SEASON
  });
});

// СПИСОК ИГРОКОВ
app.get("/api/players", async (req, res) => {
  const { data, error } = await supabase
    .from("players")
    .select(
      "id,nickname,clicks,tokens,rank,season_clicks,season_rank,calibration_completed,season_number"
    )
    .order("season_clicks", { ascending: false })
    .limit(100);

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  res.json(data);
});

// ПРОФИЛЬ ИГРОКА
app.get("/api/players/:id", async (req, res) => {
  if (!validId(req.params.id)) {
    return res.status(400).json({ error: "Неверный ID" });
  }

  const { data, error } = await supabase
    .from("players")
    .select(
      "id,nickname,clicks,tokens,rank,season_clicks,season_rank,calibration_completed,season_number"
    )
    .eq("id", req.params.id)
    .maybeSingle();

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  res.json(data);
});

// СОЗДАНИЕ ИЛИ ПОЛУЧЕНИЕ ИГРОКА
app.post("/api/players", async (req, res) => {
  try {
    const { id, nickname } = req.body || {};

    if (!validId(id)) {
      return res.status(400).json({ error: "Неверный ID" });
    }

    const player = await getPlayer(id, nickname);
    res.json(player);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ОБЫЧНЫЕ КЛИКИ
const clickBuckets = new Map();

app.post("/api/click", async (req, res) => {
  try {
    const { id, delta } = req.body || {};

    if (
      !validId(id) ||
      !Number.isInteger(delta) ||
      delta < 1 ||
      delta > 30
    ) {
      return res.status(400).json({
        error: "Некорректные данные"
      });
    }

    const player = await getPlayer(id);

    if (!player.calibration_completed) {
      return res.status(403).json({
        error: "Сначала пройди калибровку"
      });
    }

    const now = Date.now();

    let bucket = clickBuckets.get(id) || {
      tokens: 30,
      time: now
    };

    bucket.tokens = Math.min(
      30,
      bucket.tokens +
      (now - bucket.time) *
      (MAX_CLICKS_PER_SECOND / 1000)
    );

    bucket.time = now;

    if (bucket.tokens < delta) {
      clickBuckets.set(id, bucket);

      const violation = await registerRateViolation(id);

      if (violation.confirmed) {
        const updatedPlayer = await getPlayer(id);

        return res.status(429).json({
          error: "Подтверждённое нарушение скорости кликов",
          anticheat: violation.result,
          player: updatedPlayer
        });
      }

      return res.status(429).json({
        error: "Слишком быстрые клики",
        warning: true,
        attempts: violation.attempts || 0
      });
    }

    bucket.tokens -= delta;
    clickBuckets.set(id, bucket);

    const total = Number(player.clicks || 0) + delta;
    const season = Number(player.season_clicks || 0) + delta;

    const { data, error } = await supabase
      .from("players")
      .update({
        clicks: total,
        rank: getRank(total),
        season_clicks: season,
        season_rank: getRank(season)
      })
      .eq("id", id)
      .select(
        "id,nickname,clicks,tokens,rank,season_clicks,season_rank"
      )
      .single();

    if (error) throw error;

    res.json({
      success: true,
      player: data
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ОБМЕН КЛИКОВ НА ЖЕТОНЫ
app.post("/api/exchange", async (req, res) => {
  try {
    const { id, amount } = req.body || {};

    const allowedAmounts = [
      100, 500, 1000, 5000, 10000
    ];

    if (
      !validId(id) ||
      !Number.isInteger(amount) ||
      !allowedAmounts.includes(amount)
    ) {
      return res.status(400).json({
        error: "Некорректные данные обмена"
      });
    }

    const { data, error } = await supabase.rpc(
      "exchange_clicks_for_tokens",
      {
        p_player_id: id,
        p_amount: amount
      }
    );

    if (error) {
      if (
        error.message.includes("not enough clicks") ||
        error.message.includes("Player not found")
      ) {
        return res.status(400).json({
          error: "Игрок не найден или недостаточно кликов"
        });
      }

      throw error;
    }

    res.json(data);
  } catch (e) {
    res.status(500).json({
      error: e.message
    });
  }
});

// СОСТОЯНИЕ КАЛИБРОВКИ
app.get("/api/calibration/:playerId", async (req, res) => {
  try {
    const id = req.params.playerId;

    if (!validId(id)) {
      return res.status(400).json({ error: "Неверный ID" });
    }

    const player = await getPlayer(id);

    const { data, error } = await supabase
      .from("calibration_matches")
      .select("match_number,clicks,started_at,finished_at")
      .eq("player_id", id)
      .eq("season_number", SEASON)
      .order("match_number");

    if (error) throw error;

    res.json({
      completed: Boolean(player.calibration_completed),
      matches: data || [],
      season: SEASON
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// НАЧАЛО МАТЧА
app.post("/api/calibration/start", async (req, res) => {
  try {
    const { id, nickname } = req.body || {};

    if (!validId(id)) {
      return res.status(400).json({ error: "Неверный ID" });
    }

    const player = await getPlayer(id, nickname);

    if (player.calibration_completed) {
      return res.status(409).json({
        error: "Калибровка уже завершена"
      });
    }

    const { data: rows, error } = await supabase
      .from("calibration_matches")
      .select("*")
      .eq("player_id", id)
      .eq("season_number", SEASON)
      .order("match_number");

    if (error) throw error;

    const matches = rows || [];
    const active = matches.find(m => !m.finished_at);

    if (active) {
      return res.json({
        token: active.session_token,
        matchNumber: active.match_number,
        startedAt: active.started_at,
        duration: MATCH_SECONDS,
        clicks: active.clicks
      });
    }

    const done = matches.filter(m => m.finished_at).length;

    if (done >= MATCH_COUNT) {
      return res.status(409).json({
        error: "Все матчи завершены"
      });
    }

    const token = crypto.randomUUID();

    const { data: match, error: createError } = await supabase
      .from("calibration_matches")
      .insert({
        player_id: id,
        season_number: SEASON,
        match_number: done + 1,
        session_token: token,
        clicks: 0,
        started_at: new Date().toISOString()
      })
      .select("*")
      .single();

    if (createError) throw createError;

    res.json({
      token,
      matchNumber: match.match_number,
      startedAt: match.started_at,
      duration: MATCH_SECONDS,
      clicks: 0
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// СОХРАНЕНИЕ КЛИКОВ КАЛИБРОВКИ
app.post("/api/calibration/report", async (req, res) => {
  try {
    const { id, token, delta } = req.body || {};
    const amount = Number(delta);

    if (
      !validId(id) ||
      typeof token !== "string" ||
      !Number.isInteger(amount) ||
      amount < 1 ||
      amount > 30
    ) {
      return res.status(400).json({
        error: "Некорректные данные"
      });
    }

    const { data: match, error } = await supabase
      .from("calibration_matches")
      .select("*")
      .eq("player_id", id)
      .eq("season_number", SEASON)
      .eq("session_token", token)
      .is("finished_at", null)
      .maybeSingle();

    if (error) throw error;

    if (!match) {
      return res.status(404).json({
        error: "Матч не найден"
      });
    }

    const elapsed = Math.max(
      0,
      (Date.now() - new Date(match.started_at).getTime()) / 1000
    );

    const allowed = Math.floor(
      elapsed * MAX_CLICKS_PER_SECOND
    );

    const next = Number(match.clicks || 0) + amount;

    if (next > allowed) {
      const violation = await registerRateViolation(id);

      if (violation.confirmed) {
        const updatedPlayer = await getPlayer(id);

        return res.status(429).json({
          error: "Подтверждённое нарушение скорости кликов",
          anticheat: violation.result,
          player: updatedPlayer
        });
      }

      return res.status(429).json({
        error: "Слишком быстрая активность",
        warning: true,
        attempts: violation.attempts || 0,
        clicks: Number(match.clicks || 0)
      });
    }

    const { data: updated, error: updateError } = await supabase
      .from("calibration_matches")
      .update({ clicks: next })
      .eq("id", match.id)
      .eq("session_token", token)
      .is("finished_at", null)
      .select("clicks")
      .single();

    if (updateError) throw updateError;

    res.json({ clicks: updated.clicks });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ЗАВЕРШЕНИЕ МАТЧА И НАЧИСЛЕНИЕ КЛИКОВ
app.post("/api/calibration/finish", async (req, res) => {
  try {
    const { id, token } = req.body || {};

    if (!validId(id) || typeof token !== "string") {
      return res.status(400).json({
        error: "Некорректные данные"
      });
    }

    const { data: match, error } = await supabase
      .from("calibration_matches")
      .select("*")
      .eq("player_id", id)
      .eq("season_number", SEASON)
      .eq("session_token", token)
      .is("finished_at", null)
      .maybeSingle();

    if (error) throw error;

    if (!match) {
      return res.status(404).json({
        error: "Матч не найден"
      });
    }

    const elapsed =
      (Date.now() - new Date(match.started_at).getTime()) / 1000;

    if (elapsed < MATCH_SECONDS) {
      return res.status(400).json({
        error: "Матч ещё не закончился",
        secondsLeft: Math.ceil(MATCH_SECONDS - elapsed)
      });
    }

    const { error: finishError } = await supabase
      .from("calibration_matches")
      .update({ finished_at: new Date().toISOString() })
      .eq("id", match.id)
      .eq("session_token", token)
      .is("finished_at", null);

    if (finishError) throw finishError;

    const { data: matches, error: matchesError } = await supabase
      .from("calibration_matches")
      .select("match_number,clicks,finished_at")
      .eq("player_id", id)
      .eq("season_number", SEASON)
      .order("match_number");

    if (matchesError) throw matchesError;

    const finished = (matches || []).filter(m => m.finished_at);

    if (finished.length < MATCH_COUNT) {
      return res.json({
        matchFinished: true,
        matchNumber: match.match_number,
        matchClicks: Number(match.clicks || 0),
        completedMatches: finished.length,
        totalMatches: MATCH_COUNT
      });
    }

    const total = finished.reduce(
      (sum, m) => sum + Number(m.clicks || 0),
      0
    );

    const player = await getPlayer(id);

    if (player.calibration_completed) {
      return res.status(409).json({
        error: "Калибровка уже завершена"
      });
    }

    const totalClicks = Number(player.clicks || 0) + total;

    const { data: saved, error: saveError } = await supabase
      .from("players")
      .update({
        clicks: totalClicks,
        rank: getRank(totalClicks),
        season_clicks: total,
        season_rank: getRank(total),
        calibration_completed: true,
        season_number: SEASON
      })
      .eq("id", id)
      .eq("calibration_completed", false)
      .select(
        "id,nickname,clicks,tokens,rank,season_clicks,season_rank,calibration_completed,season_number"
      )
      .maybeSingle();

    if (saveError) throw saveError;

    if (!saved) {
      return res.status(409).json({
        error: "Калибровка уже начислена"
      });
    }

    res.json({
      matchFinished: true,
      calibrationCompleted: true,
      calibrationClicks: total,
      player: saved
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// WEBSOCKET
// СОСТОЯНИЕ ОГНЕННОГО КОЗЛА
app.get("/api/fire-goat/:id", async (req, res) => {
  try {
    const id = req.params.id;

    if (!validId(id)) {
      return res.status(400).json({ error: "Неверный ID" });
    }

    await getPlayer(id);

    const { data, error } = await supabase
      .from("fire_goat_progress")
      .select("hp,total_hits,completed_at,reward_claimed")
      .eq("player_id", id)
      .maybeSingle();

    if (error) throw error;

    res.json(data || {
      hp: 100000,
      total_hits: 0,
      completed_at: null,
      reward_claimed: false
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// УДАР ПО ОГНЕННОМУ КОЗЛУ
app.post("/api/fire-goat/hit", async (req, res) => {
  try {
    const { id, hits } = req.body || {};

    if (!validId(id) || hits !== 1) {
      return res.status(400).json({
        error: "Некорректный удар"
      });
    }

    await getPlayer(id);

    const { data, error } = await supabase.rpc(
      "damage_fire_goat",
      {
        p_player_id: id,
        p_hits: 1
      }
    );

    if (error) throw error;

    const row = Array.isArray(data) ? data[0] : data;

    if (!row) {
      throw new Error("Не удалось получить состояние босса");
    }

    res.json({
      hp: row.hp,
      total_hits: row.total_hits,
      completed: Boolean(row.completed_at)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ОГНЕННАЯ ДОЛИНА: состояние Золотого козла
app.get("/api/fire-goat/:id", async (req, res) => {
  try {
    const id = req.params.id;

    if (!validId(id)) {
      return res.status(400).json({ error: "Неверный ID" });
    }

    await getPlayer(id);

    const { data, error } = await supabase
      .from("fire_goat_progress")
      .select("hp,total_hits,completed_at")
      .eq("player_id", id)
      .maybeSingle();

    if (error) throw error;

    res.json({
      hp: data ? data.hp : 100000,
      total_hits: data ? data.total_hits : 0,
      completed: Boolean(data && data.completed_at)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// УДАР ПО ЗОЛОТОМУ КОЗЛУ
app.post("/api/fire-goat/hit", async (req, res) => {
  try {
    const { id, hits } = req.body || {};

    if (
      !validId(id) ||
      !Number.isInteger(hits) ||
      hits !== 1
    ) {
      return res.status(400).json({
        error: "Некорректный удар"
      });
    }

    await getPlayer(id);

    const { data, error } = await supabase.rpc(
      "damage_fire_goat",
      {
        p_player_id: id,
        p_hits: 1
      }
    );

    if (error) throw error;

    const row = Array.isArray(data) ? data[0] : data;

    if (!row) {
      throw new Error("Не удалось получить состояние босса");
    }

    res.json({
      hp: row.hp,
      total_hits: row.total_hits,
      completed: Boolean(row.completed_at)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

wss.on("connection", ws => {
  ws.send(JSON.stringify({
    type: "connected",
    version: "1.3"
  }));
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(
    "КЛИКЕР РАНК 1.3 server started on port " + PORT
  );
});
