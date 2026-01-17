import sys, json, wave
from vosk import Model, KaldiRecognizer
import langdetect

if len(sys.argv) < 2:
    print(json.dumps({"text": "", "lang": "en"}))
    sys.exit()

wav_path = sys.argv[1]
wf = wave.open(wav_path, "rb")

if wf.getnchannels() != 1 or wf.getsampwidth() != 2 or wf.getframerate() != 16000:
    print(json.dumps({"text": "Invalid audio format", "lang": "en"}))
    sys.exit()

# Step 1: Try English first
model = Model("vosk-model-small-en-us-0.15")
rec = KaldiRecognizer(model, wf.getframerate())
final_text = ""
while True:
    data = wf.readframes(4000)
    if len(data) == 0:
        break
    if rec.AcceptWaveform(data):
        result = json.loads(rec.Result())
        final_text += " " + result.get("text", "")
final_result = json.loads(rec.FinalResult())
final_text += " " + final_result.get("text", "")
final_text = final_text.strip()
wf.close()

# Step 2: Detect if Hindi
try:
    detected = langdetect.detect(final_text)
except:
    detected = "en"

if detected == "hi" or any("\u0900" <= c <= "\u097F" for c in final_text):
    wf = wave.open(wav_path, "rb")
    hi_model = Model("vosk-model-small-hi-0.22")
    rec_hi = KaldiRecognizer(hi_model, wf.getframerate())
    final_text = ""
    while True:
        data = wf.readframes(4000)
        if len(data) == 0:
            break
        if rec_hi.AcceptWaveform(data):
            result = json.loads(rec_hi.Result())
            final_text += " " + result.get("text", "")
    final_result = json.loads(rec_hi.FinalResult())
    final_text += " " + final_result.get("text", "")
    wf.close()
    detected = "hi"

print(json.dumps({"text": final_text.strip(), "lang": detected}))