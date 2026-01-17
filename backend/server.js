import dotenv from "dotenv";
dotenv.config();

import express from "express";
import cors from "cors";
import multer from "multer";
import fs from "fs";
import fetch from "node-fetch";
import sockjs from "sockjs";
import { createServer } from "http";
import { execFile } from "child_process";
import util from "util";
const execFilePromise = util.promisify(execFile);

// 🧹 Utility — removes duplicate words and repeated short phrases
const cleanTranscript = (str) => {
  if (!str) return "";

  let cleaned = str
    .replace(/[.,!?;:'"""'']/g, "") // remove punctuation
    .replace(/\s+/g, " ") // normalize spaces
    .trim();

  // Remove consecutive duplicate words
  cleaned = cleaned
    .split(" ")
    .filter(
      (word, i, arr) =>
        word && word.toLowerCase() !== (arr[i - 1] || "").toLowerCase()
    )
    .join(" ");

  // Remove repeated short phrases
  cleaned = cleaned.replace(
    /\b([a-zA-Z\u0900-\u097F\s]{4,50})\b\s+\1\b/gi,
    "$1"
  );

  return cleaned.trim();
};

// ------------------------------------
// 1️⃣ EXPRESS SETUP
// ------------------------------------
const app = express();
app.use(
  cors({
    origin: [
      "http://localhost:5173",
      "http://10.9.183.7:5173",
      "http://192.168.1.10:5173",
      "http://192.168.1.11:5173",
      "http://192.168.1.12:5173",
    ],
    credentials: true,
  })
);
app.use(express.json());

app.get("/", (req, res) => {
  res.send("✅ LinguaLive backend is running!");
});

const upload = multer({ dest: "uploads/" });

// ------------------------------------
// 4️⃣ SOCKJS WEBSOCKET (handles chat + captions)
// ------------------------------------
const sockServer = sockjs.createServer({ prefix: "/ws" });
let connections = [];

sockServer.on("connection", (conn) => {
  console.log("🌐 SockJS client connected");
  connections.push(conn);

  conn.on("data", (message) => {
    try {
      const parsed = JSON.parse(message);

      if (parsed.type === "CHAT") {
        console.log(`💬 Message from ${parsed.sender}:`, parsed.content);
        connections.forEach((c) => {
          if (c !== conn) {
            c.write(
              JSON.stringify({
                sender: parsed.sender,
                content: parsed.content,
                type: "CHAT",
              })
            );
          }
        });
      } else if (parsed.type === "JOIN") {
        console.log(`👋 ${parsed.sender} joined`);
        connections.forEach((c) => {
          if (c !== conn) {
            c.write(
              JSON.stringify({
                sender: "System",
                content: `${parsed.sender} joined the meet.`,
                type: "SYSTEM",
              })
            );
          }
        });
      }
    } catch (err) {
      console.error("⚠️ Invalid message received:", message);
    }
  });

  conn.on("close", () => {
    connections = connections.filter((c) => c !== conn);
    console.log("❌ SockJS client disconnected");
  });
});

// ------------------------------------
// 2️⃣ TRANSLATE ENDPOINT
// ------------------------------------
app.post("/translate", async (req, res) => {
  const { text, source, target } = req.body;

  try {
    const sourceLang = source || "auto";
    const targetLang = target || "hi";

    const googleTranslateUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sourceLang}&tl=${targetLang}&dt=t&q=${encodeURIComponent(
      text
    )}`;

    const response = await fetch(googleTranslateUrl);
    const data = await response.json();

    if (data && data[0] && data[0][0] && data[0][0][0]) {
      const translatedText = data[0][0][0];
      res.json({ translatedText });
    } else {
      res.json({ translatedText: "Translation unavailable" });
    }
  } catch (err) {
    console.error("❌ Translation API failed:", err);
    res.json({ translatedText: "Translation unavailable" });
  }
});

// ------------------------------------
// 3️⃣ TRANSCRIBE ENDPOINT (LIVE SPEECH)
// ✅ FIX: Only broadcast original text, let clients translate
// ------------------------------------
app.post("/transcribe", upload.single("audio"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No audio uploaded" });

    console.log("🎤 Processing audio transcription...");

    const wavPath = `uploads/${req.file.filename}.wav`;

    await execFilePromise("ffmpeg", [
      "-y",
      "-i",
      req.file.path,
      "-ar",
      "16000",
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      wavPath,
    ]);

    const { stdout } = await execFilePromise("python3", [
      "transcribe.py",
      wavPath,
    ]);
    fs.unlinkSync(req.file.path);
    fs.unlinkSync(wavPath);

    let text = "";
    try {
      const jsonOut = JSON.parse(stdout.trim());
      text = jsonOut.text || "No speech detected";
    } catch {
      text = stdout.trim() || "No speech detected";
    }

    // 🧹 Clean transcript
    text = cleanTranscript(text);
    console.log("✅ Cleaned Transcription:", text);

    // ✅ BROADCAST ONLY ORIGINAL TEXT - clients will translate themselves
    if (text && text !== "No speech detected") {
      connections.forEach((conn) => {
        conn.write(
          JSON.stringify({
            sender: "Subtitle",
            originalText: text,
            type: "TRANSCRIPTION", // Changed type for clarity
          })
        );
      });
    }

    res.json({ text });
  } catch (err) {
    console.error("❌ Error in /transcribe:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ------------------------------------
// 🎬 TRANSLATE PRE-RECORDED VIDEO
// ✅ FIX: Only broadcast original text
// ------------------------------------
app.post("/translateVideo", upload.single("video"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No video uploaded" });

    console.log("🎬 Processing video:", req.file.originalname);
    const audioPath = `uploads/${req.file.filename}.wav`;

    // Extract audio
    await execFilePromise("ffmpeg", [
      "-y",
      "-i",
      req.file.path,
      "-ar",
      "16000",
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      audioPath,
    ]);

    const { stdout } = await execFilePromise("python3", [
      "transcribe.py",
      audioPath,
    ]);

    fs.unlinkSync(req.file.path);
    fs.unlinkSync(audioPath);

    let jsonOut = {};
    try {
      jsonOut = JSON.parse(stdout.trim());
    } catch {
      jsonOut.text = stdout.trim() || "No speech detected";
    }

    // 🧹 Clean transcript
    const cleanOriginalText = cleanTranscript(jsonOut.text || "");
    console.log("🎤 Cleaned Video Transcription:", cleanOriginalText);

    // ✅ Stream words to all clients - they translate individually
    const wordsOriginal = cleanOriginalText.split(" ");

    for (let i = 0; i < wordsOriginal.length; i++) {
      const word = wordsOriginal[i] || "";

      connections.forEach((conn) =>
        conn.write(
          JSON.stringify({
            sender: "Subtitle",
            originalText: word,
            type: "TRANSCRIPTION",
          })
        )
      );

      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    res.json({ text: cleanOriginalText });
  } catch (err) {
    console.error("❌ Error in /translateVideo:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ------------------------------------
// 5️⃣ START SERVER
// ------------------------------------
const server = createServer(app);
sockServer.installHandlers(server);

const PORT = 5050;
server.listen(PORT, "0.0.0.0", () => {
  console.log(`✅ LinguaLive backend running on http://localhost:${PORT}`);
  console.log(`✅ SockJS WebSocket available at ws://localhost:${PORT}/ws`);
});