---
schema: 1
id: app.product
kind: product
status: draft
title: "Speech app: purpose and features"
---

## Intent
The app turns typed text into spoken audio on the user's own machine. It exists so that no text leaves the computer.

## Engines

| | Kokoro | Orpheus |
|---|---|---|
| Speed control | Yes, 0.5 to 2.0 | No |
| Longest segment | 400 characters | 180 characters |
| Download | About 330 MB | About 2.5 GB |

## Flow

```text
Browser
   |  POST /tts, poll status every 400 ms
   v
Server
```

## Limits

- A pause is at most 60 seconds long. An empty text is rejected.
- The library lists saved results newest first.
- A request without a voice uses af_heart.
