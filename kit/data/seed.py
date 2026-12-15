"""Built-in document schemas and the season-3 plan seed."""
import hashlib
import json

from . import now

SHOT_TYPES = ["type", "object3d", "diagram", "chart", "macro", "wide", "ui", "compare", "recap", "endcard"]

BUILTIN_SCHEMAS = {
    "storyboard": {
        "type": "object",
        "required": ["title", "shots"],
        "properties": {
            "title": {"type": "string"},
            "duration": {"type": "number", "minimum": 0},
            "fps": {"type": "integer", "minimum": 1},
            "format": {"type": "string", "pattern": r"^\d+x\d+$"},
            "language": {"type": "string"},
            "template": {"type": "string"},
            "shots": {
                "type": "array", "minItems": 1,
                "items": {
                    "type": "object",
                    "required": ["id", "type", "start", "end"],
                    "properties": {
                        "id": {"type": "string"},
                        "type": {"type": "string", "enum": SHOT_TYPES},
                        "start": {"type": "number", "minimum": 0},
                        "end": {"type": "number", "minimum": 0},
                        "teaches": {"type": "string"},
                        "screen": {"type": "string"},
                        "motion": {"type": "string"},
                        "transition": {"type": "string"},
                        "sound": {"type": "string"},
                        "check": {"type": "string"},
                    },
                },
            },
        },
    },
    "cues": {
        "type": "object",
        "required": ["events"],
        "properties": {
            "events": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["t", "file"],
                    "properties": {
                        "t": {"type": "number", "minimum": 0},
                        "file": {"type": "string"},
                        "db": {"type": "number"},
                        "align": {"type": "string", "enum": ["peak", "end", "start"]},
                    },
                },
            },
            "music": {
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": {"type": "string"},
                    "start": {"type": "number", "minimum": 0},
                    "lufs": {"type": "number"},
                },
            },
        },
    },
    "voice": {
        "type": "object",
        "required": ["version"],
        "properties": {
            "version": {"type": "integer", "minimum": 0},
            "agreement": {"type": ["number", "null"]},
            "take": {"type": "object"},
            "lines": {"type": "object"},
            "film": {"type": "object"},
            "pieces": {"type": "array"},
            "voice": {"type": ["object", "null"]},
        },
    },
    "words": {
        "type": "object",
        "required": ["words"],
        "properties": {
            "words": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["text", "start", "end"],
                    "properties": {
                        "text": {"type": "string"},
                        "start": {"type": "number"},
                        "end": {"type": "number"},
                    },
                },
            },
        },
    },
    "take": {
        "type": "object",
        "required": ["sha", "model", "voice"],
        "properties": {
            "sha": {"type": "string"},
            "model": {"type": "string"},
            "voice": {"type": "string"},
            "languageCode": {"type": "string"},
        },
    },
    "template": {
        "type": "object",
        "required": ["key", "name", "version"],
        "properties": {
            "key": {"type": "string"},
            "name": {"type": "string"},
            "version": {"type": "integer", "minimum": 1},
            "palette": {"type": "array"},
        },
    },
}


def seed_schemas(store):
    """Insert the built-in schema bodies once; an existing kind is untouched."""
    for kind, schema in BUILTIN_SCHEMAS.items():
        raw = json.dumps(schema, ensure_ascii=False, sort_keys=True)
        sha = hashlib.sha256(raw.encode()).hexdigest()[:16]
        store.insert_schema_if_absent(kind, raw, sha, now())


FEATURE_BEATS = [
    {"beat": "hook", "seconds": [3, 5]},
    {"beat": "problem", "seconds": [12, 20]},
    {"beat": "why", "seconds": [8, 12]},
    {"beat": "solution", "seconds": [18, 30]},
    {"beat": "benefit", "seconds": [20, 40]},
    {"beat": "cta", "seconds": [5, 8]},
]
PRODUCT_BEATS = [
    {"beat": "hook", "seconds": [5, 10]},
    {"beat": "problem", "seconds": [20, 30]},
    {"beat": "why", "seconds": [15, 25]},
    {"beat": "solution", "seconds": [120, 170]},
    {"beat": "benefit", "seconds": [80, 120]},
    {"beat": "cta", "seconds": [10, 15]},
]
SEASON3_PLAN = [
    ("E20", "feature", "the-extension-release", "The Extension Release",
     "Four browser channels, one reviewed ZIP, no store rollback.", None),
    ("E21", "feature", "the-cli-release", "The CLI Release",
     "Seven channels, one signed build, zero publish tokens.", None),
    ("E22", "feature", "the-mobile-release", "The Mobile Release",
     "Three app variants, two store floors, keys never on laptops.", None),
    ("E23", "feature", "the-pages-own-words", "The Page's Own Words",
     "Per-page copy files, five rules, CI fails on a missing translation.",
     "The missing-file check is a playbook plan, not a shipped pack test."),
    ("E24", "feature", "what-changed", "What Changed",
     "The playbook moved: four new guides, nine revised, 21 packs, one launcher.", None),
    ("B01", "product", "beautiful-android", "Beautiful Android",
     "21 detekt rules and a zero-issue budget.", None),
    ("B02", "product", "beautiful-cli", "Beautiful CLI",
     "The core cannot import terminal, fs or process; 14 pinned rule families.", None),
    ("B03", "product", "beautiful-cli-rust", "Beautiful CLI Rust",
     "11 scanner rules; no production panic, exit-code table.", None),
    ("B04", "product", "beautiful-desktop-gpui", "Beautiful Desktop GPUI",
     "12 rules; UI thread free, keychain, signed updates.", None),
    ("B05", "product", "beautiful-devops", "Beautiful DevOps",
     "10 policy rules; deny by default.", None),
    ("B06", "product", "beautiful-devops-cli", "Beautiful DevOps CLI",
     "10 rules; OIDC publishing, no npm token.", None),
    ("B07", "product", "beautiful-devops-extension", "Beautiful DevOps Extension",
     "10 rules; separate channels, deterministic bundle.", None),
    ("B08", "product", "beautiful-devops-frontend", "Beautiful DevOps Frontend",
     "9 rules; immutable hashed assets, strict CSP.",
     "Gate self-test red at HEAD: version-skew-retained fires on its passing fixture and two rules lack fixtures. Never claim proven."),
    ("B09", "product", "beautiful-devops-mobile", "Beautiful DevOps Mobile",
     "6 rules; signing custody, staged rollout.", None),
    ("B10", "product", "beautiful-electron", "Beautiful Electron",
     "15 rule families; the renderer never imports Node or Electron.", None),
    ("B11", "product", "beautiful-extension", "Beautiful Extension",
     "15 rule families; the domain never touches chrome.", None),
    ("B12", "product", "beautiful-go", "Beautiful Go",
     "10 linters; depguard architecture law.", None),
    ("B13", "product", "beautiful-ios", "Beautiful iOS",
     "9 opt-in SwiftLint rules; no force unwrap.", None),
    ("B14", "product", "beautiful-j2ee", "Beautiful J2EE",
     "22 Checkstyle modules plus SpotBugs.", None),
    ("B15", "product", "beautiful-mcp", "Beautiful MCP",
     "31 clippy lints; no ambient authority, plan-hash approval.", None),
    ("B16", "product", "beautiful-nodejs", "Beautiful Node.js",
     "12 families; an I/O wall around the domain.", None),
    ("B17", "product", "beautiful-python", "Beautiful Python",
     "Two active import contracts plus one dormant skeleton; 19 ruff rules.",
     "slice-independence is commented out at HEAD; say two active plus one dormant."),
    ("B18", "product", "beautiful-qt", "Beautiful Qt",
     "6 clang-tidy families; warnings as errors.", None),
    ("B19", "product", "beautiful-react", "Beautiful React",
     "15 families; the View never imports the SDK, token colors, declarative charts.", None),
    ("B20", "product", "beautiful-react-native", "Beautiful React Native",
     "14 families; View/ViewModel/SDK walls.", None),
    ("B21", "product", "beautiful-rust", "Beautiful Rust",
     "31 clippy lints; unwrap is a warning and every suppression explains itself.", None),
]
