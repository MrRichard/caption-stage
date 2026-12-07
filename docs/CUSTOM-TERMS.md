# Adding custom terms (names, places, lingo)

Everything Caption Stage knows about your world lives in one file: **`data/lexicon.yaml`**. To open it, use the **Edit file** button in the operator window's *Lexicon* panel. Saved changes are picked up immediately, so you don't need to restart.

Each term you add:

1. **gets spelled right**, because it's sent to the speech engine before you start talking,
2. **gets auto-fixed** when you list how it gets misheard (`sounds_like`),
3. **gets suggested** when the engine writes something close (a *Fix / Ignore* chip on the operator screen),
4. **is coloured by type** in the captions and on the map,
5. **grows the mind map** once it's mentioned, connected to the places and people you've said it relates to.

---

## 1. Types and colours

List your types once at the top, each with a colour. You can use any names you like.

```yaml
types:
  place:   { color: "#ffd166", label: "Places",   place: true }      # yellow
  person:  { color: "#4cc9f0", label: "People",   spotlight: true }  # blue
  concept: { color: "#ff6b6b", label: "Concepts" }                   # red
  group:   { color: "#c77dff", label: "Groups" }                     # purple
  item:    { color: "#80ed99", label: "Items" }                      # green
```

| Setting | Meaning |
|---|---|
| `color` | Any CSS colour: `"#ffd166"`, `"gold"`, `"rgb(255,200,0)"`. Use quotes around hex values. |
| `label` | Name shown in the map legend. |
| `place: true` | Things of this type are **locations**. They form the map's structure and can be "where we are". The types `place`, `location`, `planet`, `moon`, `city`, `town`, `community`, `building`, `base`, `station`, `ship`, `region` and `world` count as places automatically. |
| `spotlight: true` | The **most recently mentioned** one glows on the map for 5 minutes. The types `person`, `character`, `npc`, `pc` and `player` are spotlighted automatically. |

Colours that read well on the black stage background: yellow `#ffd166`, blue `#4cc9f0`, red `#ff6b6b`, purple `#c77dff`, green `#80ed99`, orange `#f4a261`, pink `#ff8fab`, teal `#2ec4b6`.

---

## 2. Entries

```yaml
entities:
  - id: joanna                  # short unique key (lowercase, no spaces); other entries refer to it
    name: Joanna                # how it should be written on screen
    type: person                # one of your types
    aliases: [Jo]               # other ways people say it (also recognised and highlighted)
    sounds_like: [joan ah]      # known mishearings, auto-replaced with the name
    location: right-and-honorable   # where this person/thing is usually found (a place id)
    relations:
      sister of: hora           # relationship -> another entry's id
    notes: Barkeep's daughter.  # for you; not shown on stage
```

| Field | Use for |
|---|---|
| `id` | Optional. Generated from the name if left out, but set it yourself so links don't break if you rename. |
| `aliases` | Nicknames, short forms, "the Red Planet". |
| `sounds_like` | What the engine actually wrote when it got it wrong. Copy it straight from the operator screen. |
| `parent` | **For places:** the place it's inside (`awastore` → `parent: mars`). |
| `location` | **For everything else:** the place it belongs to (`joanna` → `location: right-and-honorable`). |
| `relations` | Any other connection. See section 3. |

You can give the structure line its own wording with the object form: `parent: { id: jupiter, label: near }` draws "near" instead of "in".

---

## 3. Relationships

There are two equivalent ways to write them. Use whichever reads better to you.

**Short form** (relationship: target, or a list of targets):

```yaml
    relations:
      sister of: hora
      works for: [red-concord]
      enemy of: [kael, the-warden]
```

**Long form** (handy when you want to add more later):

```yaml
    relations:
      - { to: hora, label: sister of }
      - { to: red-concord, label: works for }
```

A relationship line appears on the map **only once both ends have been mentioned at the table**. You can write the whole world's secrets into the file without spoiling anything: Joanna's "sister of" line to Hora stays hidden until the players have heard about both.

---

## 4. How the map uses all this

**Where are we?** The map keeps the **current region** on screen (for example everything on Mars) and puts a *You are here* marker on the current place.
- The current place changes when the speech sounds like travel: "you **arrive at** Awastore", "**inside** the Right and Honorable", "**head to** Fewlia Base", "**meanwhile in**…".
- A place mentioned in passing ("the executive you met **on** Fewlia Base") does **not** move the party.
- To fix it by hand, use *Mind map → We are here* in the operator window. Picking a place pins it there; picking *Auto* lets speech move it again.
- To add your own travel phrases, put them at the top of the file:

  ```yaml
  movement_words: [teleport to, jump to, warp to]
  ```

**Who did we just meet?** The most recently mentioned person is **spotlighted** (bigger, glowing) for 5 minutes. You can change how long under `map.highlightMinutes` in `data/settings.json`.

**Connections to far-away things.** If someone on screen connects to someone in *another* region, that person appears as a **note at the edge of the screen** with a line to them:

```
┌──────────────────────────────┐
│ Hora                         │
│ Joanna — sister of Hora      │  ←─ ─ ─ ─ (Joanna, on screen)
│ FEWLIA BASE · JUPITER        │
└──────────────────────────────┘
```

**Removing a wrong connection.** The operator window lists *Connections to check*. These are links to other regions, plus "said together" links the app inferred because two names came up in the same sentence. Click **✕** on any that aren't true and they disappear from the map. *Restore removed* brings them all back.

**Two entries with the same name.** If two entries share a name or alias (two different "Hora"s), the app picks the one in the current region, otherwise whoever was mentioned most recently. The caption gets a small picker on the operator screen ("Hora is [Hora (Fewlia Base · Jupiter)]") so you can switch it.

Concepts, groups and items with no place appear on the map for 10 minutes after they're mentioned, or for as long as they're connected to something on screen.

---

## 5. Worked example

> A person on Mars lives in a community called Awastore. In the "Right and Honorable" pub we meet Joanna, and find out she is the sister of Hora, the executive we met on the Fewlia base near Jupiter.

```yaml
types:
  place:   { color: "#ffd166", label: "Places", place: true }
  person:  { color: "#4cc9f0", label: "People", spotlight: true }
  concept: { color: "#ff6b6b", label: "Concepts" }

entities:
  - id: mars
    name: Mars
    type: place

  - id: awastore
    name: Awastore
    type: place
    parent: mars
    sounds_like: [awa store]

  - id: right-and-honorable
    name: Right and Honorable
    type: place
    parent: awastore
    aliases: [the Right and Honorable pub]

  - id: jupiter
    name: Jupiter
    type: place

  - id: fewlia-base
    name: Fewlia Base
    type: place
    parent: { id: jupiter, label: near }

  - id: joanna
    name: Joanna
    type: person
    location: right-and-honorable
    relations:
      sister of: hora

  - id: hora
    name: Hora
    type: person
    location: fewlia-base
```

At the table:

| Said | Map |
|---|---|
| "You arrive at Awastore." | Awastore appears; *You are here: Awastore* |
| "Inside the Right and Honorable…" | the pub appears inside Awastore; you're now in the pub |
| "…a woman named Joanna waves you over." | Joanna appears at the pub, spotlighted |
| "She's the sister of Hora, the executive you met on Fewlia Base." | Hora is in another region (Jupiter), so an **edge note** appears: *Hora: Joanna — sister of Hora, Fewlia Base · Jupiter*. You stay in the pub. |

---

## 6. Tips

- **Avoid ordinary words as aliases.** An alias like `the pub` turns *every* pub into the Right and Honorable. Use `the Right and Honorable pub` instead unless there really is only one.
- **Collect mishearings as you play.** When the operator screen shows an auto-fix you didn't need, or a name the engine mangled, add that spelling to `sounds_like`.
- **Keep ids stable.** Relations point at ids, so rename `name:` freely but leave `id:` alone.
- **Indentation matters in YAML.** Use spaces, not tabs. If the file has a mistake, the operator window shows a red "Lexicon error" message with the line number, and the previous version stays loaded.
- **Prefer a spreadsheet?** A CSV with the columns `id, name, type, aliases, sounds_like, location, parent, links` works too (separate multiple values with `;`, and write links as `target:label`). Point `lexiconFile` in `data/settings.json` at it. YAML is needed for type colours and the short relations form.
