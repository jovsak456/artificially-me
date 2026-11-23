#!/usr/bin/env python3
"""Build docs/architecture.html (the phone-friendly map) from docs/ARCHITECTURE.md.

Run after every change to ARCHITECTURE.md, then republish the artifact:
    python3 docs/make-architecture-page.py
"""
import html
import pathlib
import re

HERE = pathlib.Path(__file__).parent
SRC = HERE / "ARCHITECTURE.md"
OUT = HERE / "architecture.html"

STYLE = """
<title>Beatrix Project Map</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&family=Space+Grotesk:wght@500;600&display=swap">
<style>
/* Layout: one reading column of numbered flows; diagrams and tables scroll sideways in their own boxes. */
:root {
  --bg: #f5f6f8; --surface: #ffffff; --fg: #15191f; --muted: #5b6472; --line: #dfe3ea;
  --accent: #2d5bd7; --chip: #e9eefc;
  --display: "Space Grotesk", "Avenir Next", system-ui, sans-serif;
  --body: "IBM Plex Sans", system-ui, -apple-system, sans-serif;
  --mono: "IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
  --bg: #0f1216; --surface: #171b21; --fg: #e8ebf0; --muted: #9aa3b2; --line: #2a303a;
  --accent: #7ea2ff; --chip: #1e2838; color-scheme: dark } }
:root[data-theme="dark"] {
  --bg: #0f1216; --surface: #171b21; --fg: #e8ebf0; --muted: #9aa3b2; --line: #2a303a;
  --accent: #7ea2ff; --chip: #1e2838; color-scheme: dark }
body { background: var(--bg); color: var(--fg); font: 15px/1.55 var(--body);
  padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); }
main { max-width: 860px; margin: 0 auto; padding-block: 28px 64px; }
h1 { font: 600 30px/1.15 var(--display); margin: 0 0 8px; text-wrap: balance; letter-spacing: -0.01em; }
h2 { font: 600 20px/1.25 var(--display); margin: 40px 0 12px; text-wrap: balance; display: flex; gap: 10px; align-items: baseline; }
h2 .n { font: 500 13px var(--mono); color: var(--accent); background: var(--chip); border-radius: 6px; padding: 2px 7px; }
p, li { max-width: 68ch; }
p { margin: 8px 0; }
.updated { font: 13px var(--mono); color: var(--muted); }
code { font: 0.88em var(--mono); background: var(--chip); border-radius: 4px; padding: 1px 5px; }
.diagram { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 12px; overflow-x: auto; margin: 12px 0; }
.diagram pre.mermaid { margin: 0; min-width: 560px; background: transparent; }
.table { overflow-x: auto; margin: 12px 0; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { text-align: left; padding: 9px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font: 600 12px var(--body); text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
tr:last-child td { border-bottom: none; }
a { color: var(--accent); }
</style>
"""


def inline(text: str) -> str:
    out = html.escape(text, quote=False)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    out = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", out)
    out = re.sub(r"(?<![\w*])_([^_]+)_(?![\w*])", r"<em>\1</em>", out)
    out = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r"\1", out)  # repo-relative links don't work in the page
    return out


def table(rows: list[str]) -> str:
    cells = [[c.strip() for c in r.strip().strip("|").split("|")] for r in rows if not re.match(r"^\|[\s:|-]+\|$", r.strip())]
    head, body = cells[0], cells[1:]
    th = "".join(f"<th>{inline(c)}</th>" for c in head)
    trs = "".join("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>" for r in body)
    return f'<div class="table"><table><thead><tr>{th}</tr></thead><tbody>{trs}</tbody></table></div>'


def convert(md: str) -> str:
    parts, lines, i = [], md.splitlines(), 0
    while i < len(lines):
        line = lines[i]
        if line.startswith("```mermaid"):
            j = i + 1
            while not lines[j].startswith("```"):
                j += 1
            src = html.escape("\n".join(lines[i + 1 : j]), quote=False)
            parts.append(f'<div class="diagram"><pre class="mermaid">{src}</pre></div>')
            i = j + 1
        elif line.startswith("|"):
            j = i
            while j < len(lines) and lines[j].startswith("|"):
                j += 1
            parts.append(table(lines[i:j]))
            i = j
        elif line.startswith("# "):
            parts.append(f"<h1>{inline(line[2:])}</h1>")
            i += 1
        elif line.startswith("## "):
            m = re.match(r"(\d+)\.\s+(.*)", line[3:])
            parts.append(f'<h2><span class="n">{m.group(1)}</span>{inline(m.group(2))}</h2>' if m else f"<h2>{inline(line[3:])}</h2>")
            i += 1
        elif line.startswith("_Last updated"):
            parts.append(f'<p class="updated">{inline(line.strip("_"))}</p>')
            i += 1
        elif line.strip():
            j = i
            while j < len(lines) and lines[j].strip() and not lines[j].startswith(("#", "|", "```")):
                j += 1
            parts.append(f"<p>{inline(' '.join(l.strip() for l in lines[i:j]))}</p>")
            i = j
        else:
            i += 1
    return "\n".join(parts)


md = SRC.read_text()
# The page is for reading on the phone: drop the note about keeping the repo doc updated.
md = re.sub(r"\*\*Keep this up to date.*?\n", "\n", md)
OUT.write_text(STYLE + "\n<main>\n" + convert(md) + "\n</main>\n")
print(f"wrote {OUT}")
