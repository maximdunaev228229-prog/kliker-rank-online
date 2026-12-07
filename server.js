
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const http = require("http");
const WebSocket = require("ws");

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

app.use(express.json());
app.use(express.static(__dirname));

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const ranks = [
  ["Дерево",500],["Бронза",675],["Серебро",750],
  ["Железо",1000],["Орёл",1500],["Феникс",2000],
  ["Чемпион",2500],["Мастер",3000],["Безумный",5000],
  ["Легенда",10000],["Мифический",15000],
  ["Бессмертный",20000],["Титан",30000],
  ["Бог кликов",40000],["Повелитель",50000]
];

function getRank(clicks) {
  let result = ranks[0][0];
  for (const r of ranks) {
    if (clicks >= r[1]) result = r[0];
  }
  return result;
}

app.get("/api/status", (req, res) => {
  res.json({ online: true });
});

app.get("/api/players", async (req, res) => {
  const { data, error } = await supabase
    .from("players")
    .select("id,nickname,clicks,rank")
    .order("clicks", { ascending: false })
    .limit(100);

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.get("/api/players/:id", async (req, res) => {
  const { data, error } = await supabase
    .from("players")
    .select("id,nickname,clicks,rank")
    .eq("id", req.params.id)
    .maybeSingle();

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.post("/api/players", async (req, res) => {
  const { id, nickname, clicks } = req.body;

  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: "Неверный ID игрока" });
  }

  const safeName = String(nickname || "Игрок").trim().slice(0, 18) || "Игрок";
  const safeClicks = Math.max(0, Math.floor(Number(clicks) || 0));

  const player = {
    id,
    nickname: safeName,
    clicks: safeClicks,
    rank: getRank(safeClicks)
  };

  const { data, error } = await supabase
    .from("players")
    .upsert(player, { onConflict: "id" })
    .select()
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "connected" }));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, "0.0.0.0", () => {
  console.log("Server started on port " + PORT);
});
