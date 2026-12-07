const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const http = require("http");
const WebSocket = require("ws");
const path = require("path");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.json());
app.use(express.static(__dirname));

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const supabase = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey)
  : null;

app.get("/api/status", (req, res) => {
  res.json({ online: true });
});

app.get("/api/players", async (req, res) => {
  if (!supabase) {
    return res.status(500).json({ error: "Supabase не настроен" });
  }

  const { data, error } = await supabase
    .from("players")
    .select("id,nickname,clicks,rank")
    .order("clicks", { ascending: false })
    .limit(100);

  if (error) return res.status(500).json({ error: error.message });

  res.json(data);
});

wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ type: "connected" }));

  ws.on("message", (message) => {
    let data;

    try {
      data = JSON.parse(message.toString());
    } catch {
      return;
    }

    if (data.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
    }
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log("Server started on port " + PORT);
});
