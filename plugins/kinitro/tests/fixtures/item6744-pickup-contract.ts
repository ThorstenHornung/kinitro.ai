// The text of item6744-pickup-contract.json, byte for byte (item 4.2.1-6744, TC-6744-19). A plugin test can import code only, so the
// fake server reads this copy; tests/pickup-contract.test.mjs keeps the two files equal.
export const CONTRACT_TEXT = String.raw`{
  "item": "4.2.1-6744",
  "fetchWithClaims": {
    "status": "ok",
    "target": {
      "agentNodeId": "0b6d4c11-52a7-4e0e-9a5b-7c3f1d2e9001",
      "chapterNodeId": "0b6d4c11-52a7-4e0e-9a5b-7c3f1d2e9002",
      "resolvedBy": "seat"
    },
    "messages": [
      {
        "cursor": "639331200000000000|6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "at": "2026-12-24T08:00:00.0000000Z",
        "kind": "user",
        "sender": "Manager",
        "text": "please look at item 4855",
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "pickup": {
          "state": "waiting",
          "mine": false
        }
      },
      {
        "cursor": "639331200600000000|6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a002",
        "at": "2026-12-24T08:01:00.0000000Z",
        "kind": "user",
        "sender": "Manager",
        "text": "taken by another session",
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a002",
        "pickup": {
          "state": "claimed",
          "mine": false,
          "session": "7c1d9a2e"
        }
      },
      {
        "cursor": "639331201200000000|6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a003",
        "at": "2026-12-24T08:02:00.0000000Z",
        "kind": "user",
        "sender": "Manager",
        "text": "a message without a job",
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a003"
      }
    ],
    "open": [
      {
        "cursor": "639331200000000000|6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "at": "2026-12-24T08:00:00.0000000Z",
        "kind": "user",
        "sender": "Manager",
        "text": "please look at item 4855",
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "pickup": {
          "state": "waiting",
          "mine": false
        }
      }
    ],
    "nextCursor": "639331201200000000|6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a003",
    "more": false,
    "hasMore": false,
    "limit": 50,
    "maxLimit": 100,
    "limitCapped": false
  },
  "claimGranted": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "claimed",
        "granted": true,
        "session": "1a2b3c4d"
      }
    ]
  },
  "claimTaken": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "claimed",
        "granted": false,
        "session": "7c1d9a2e"
      }
    ]
  },
  "claimRenewal": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "claimed",
        "granted": true,
        "session": "1a2b3c4d"
      }
    ]
  },
  "confirm": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "picked_up",
        "granted": true,
        "session": "1a2b3c4d",
        "pickedUpAt": "2026-12-24T08:00:30.0000000Z"
      }
    ]
  },
  "confirmTaken": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "taken",
        "granted": false,
        "session": "7c1d9a2e"
      }
    ]
  },
  "release": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "waiting",
        "granted": true
      }
    ]
  },
  "notTracked": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a003",
        "state": "not_tracked",
        "granted": false
      }
    ]
  },
  "claimNotFound": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "not_found",
        "granted": false
      }
    ]
  },
  "claimExpired": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "expired",
        "granted": false
      }
    ]
  },
  "claimPickedUp": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "picked_up",
        "granted": false,
        "session": "7c1d9a2e",
        "pickedUpAt": "2026-12-24T08:00:30.0000000Z"
      }
    ]
  },
  "claimRepeat": {
    "status": "ok",
    "results": [
      {
        "messageId": "6f1c2b9e-8a41-4f0d-9c3a-2d7e5b10a001",
        "state": "picked_up",
        "granted": true,
        "session": "1a2b3c4d",
        "pickedUpAt": "2026-12-24T08:00:30.0000000Z"
      }
    ]
  },
  "argumentInvalid": {
    "status": "error",
    "error": "argument_invalid",
    "message": "'action' of 'mirror-messaging' must be one of: append, fetch. Nothing was done.",
    "field": "action",
    "allowed": [
      "append",
      "fetch"
    ],
    "retryable": false,
    "transient": false
  },
  "argumentUnknown": {
    "status": "error",
    "error": "argument_unknown",
    "message": "'claims' is not an argument of 'mirror-messaging'. Nothing was done. Allowed: action, answer, cursor, eventTs, limit, platform, prompt, promptFrom, promptSender, sessionId, turnId.",
    "field": "claims",
    "allowed": [
      "action",
      "answer",
      "cursor",
      "eventTs",
      "limit",
      "platform",
      "prompt",
      "promptFrom",
      "promptSender",
      "sessionId",
      "turnId"
    ],
    "retryable": false,
    "transient": false
  }
}
`
