
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const http = require("http");
const WebSocket = require("ws");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.json());

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const online = new Map();

async function getLeaderboard() {
  const { data, error } = await supabase
    .from("players")
    .select("id,nickname,clicks,rank")
    .order("clicks", { ascending: false })
    .limit(20);

  if (error) {
    console.error(error);
    return [];
  }
  return data || [];
}

async function broadcast() {
  const message = JSON.stringify({
    type: "leaderboard",
    leaderboard: await getLeaderboard(),
    online: online.size
  });

  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}

wss.on("connection", socket => {
  let playerId = null;

  socket.on("message", async raw => {
    try {
      const data = JSON.parse(raw.toString());

      if (data.type === "login") {
        playerId = String(data.id || "").slice(0, 64);
        const nickname = String(data.name || "Игрок").slice(0, 20);

        if (!playerId) return;

        const { error } = await supabase
          .from("players")
          .upsert({
            id: playerId,
            nickname
          }, { onConflict: "id", ignoreDuplicates: true });

        if (error) throw error;

        const { data: player, error: readError } = await supabase
          .from("players")
          .select("*")
          .eq("id", playerId)
          .single();

        if (readError) throw readError;

        online.set(playerId, socket);

        socket.send(JSON.stringify({
          type: "myData",
          player
        }));

        await broadcast();
      }

      if (data.type === "click" && playerId) {
        const { data: player, error } = await supabase
          .from("players")
          .select("clicks")
          .eq("id", playerId)
          .single();

        if (error) throw error;

        const newClicks = player.clicks + 1;

        const { error: updateError } = await supabase
          .from("players")
          .update({
            clicks: newClicks,
            updated_at: new Date().toISOString()
          })
          .eq("id", playerId);

        if (updateError) throw updateError;

        socket.send(JSON.stringify({
          type: "myClicks",
          clicks: newClicks
        }));

        await broadcast();
      }
    } catch (error) {
      console.error("Server error:", error.message);
    }
  });

  socket.on("close", async () => {
    if (playerId && online.get(playerId) === socket) {
      online.delete(playerId);
    }
    await broadcast();
  });
});

app.get("/api/status", async (req, res) => {
  res.json({
    online: online.size,
    leaderboard: await getLeaderboard()
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log("KLIKER RANK ONLINE SERVER STARTED");
});
