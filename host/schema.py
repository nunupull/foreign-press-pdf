"""JSON Schemas for structured model responses."""


def obj(**properties):
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


def array(items):
    return {"type": "array", "items": items}


STRING = {"type": "string"}
INTEGER = {"type": "integer"}

BRIEF_SCHEMA = obj(
    summary_zh=STRING,
    tone=STRING,
    glossary=array(obj(source=STRING, zh=STRING)),
)

VOCABULARY = array(obj(
    surface=STRING, term=STRING, ipa=STRING, pos=STRING, definition=STRING,
    definition_en=STRING, synonym=STRING, example=STRING, example_zh=STRING,
    usage=STRING, note=STRING, importance=INTEGER,
))

OUTPUT_SCHEMA = obj(
    title_zh=STRING,
    deck_zh=STRING,
    title_vocabulary=VOCABULARY,
    deck_vocabulary=VOCABULARY,
    paragraphs=array(obj(id=INTEGER, translation=STRING, vocabulary=VOCABULARY)),
    analyses=array(obj(
        id=INTEGER,
        importance=INTEGER,
        segments=array(obj(
            kind={"type": "string", "enum": ["plain", "main", "blue", "purple", "green", "orange"]},
            text=STRING,
        )),
        context=STRING,
        core=STRING,
        details=array(STRING),
        meaning=STRING,
    )),
)

LAYOUT_SCHEMA = obj(
    join_after=array(INTEGER),
    columns={"type": "string", "enum": ["balanced", "body", "notes"]},
    spacing={"type": "string", "enum": ["standard", "open", "compact"]},
    opening={"type": "string", "enum": ["drop_cap", "plain"]},
    map_title=STRING,
    outline=array(obj(
        label=STRING,
        points=array(obj(end_paragraph=INTEGER, label=STRING, summary=STRING)),
    )),
    exercises=array(obj(prompt_zh=STRING, cue=STRING, answer_en=STRING)),
)
