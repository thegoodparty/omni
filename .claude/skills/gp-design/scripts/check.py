#!/usr/bin/env python3
"""Catch what review misses: banned words, dead links, external requests, design
system rules in the flows, and a missing How we read the task, open questions list, Sends line,
flow, Other states, Built from, What changes from today or Mutations list.

Usage: check.py [--skip-build-shape] <index.html>
Exits 1 and lists problems if any are found.

A page whose <main> carries data-design="one" (from page-template-one.html) is
one design: only #option-a is checked, any other option fails, and the
no-recommendation words are allowed. data-picked="x" (a revision round) checks
only #option-x.

Each option is drawn in <work>/flow/<option-id>.tsx with the real styleguide
components (assets/flow-template.tsx) and rendered by build.py. The section needs
its mounts (data-gp-head, data-gp-flow, data-gp-states), and index.html must be
built from the current flow file. scripts/flow/lint.mjs checks each flow file:
imports, raw elements, restyled components (data-mutation), hand-drawn looks
(data-source or data-gap), hardcoded colors, style={}, shrinking, odd spacing,
unearned muted text and banners, data-go targets, an entry screen and at least
one state. The Other states appendix (#<x>-appendix) holds only its mount, and
the page's state snapshots are exactly the states the flow exports. Each
data-mutation and data-gap marker needs a row in the option's
#<x>-mutations block quoting the marker's text after its kind.

Copy is read from the page and from build.py's snapshot of every screen and
state (<template data-gp-snapshot>). Banned words are read at run time from "##
Words we do not use" in docs/product-copy.md, found by walking up from this
script; the check fails if the doc or the list is missing. Banned words and
exclamation points are checked in the copy the design writes; in text copied
as shipped (under data-source or data-earned) they stay, and each has to be
named under "Rulebook vs code" in #questions. Banned words, the
Serve vocabulary and bare "...ing..." loading lines are not checked inside
#questions, #<x>-drops or <code>, so old shipped strings and real prop names
can be quoted there. aria-label, placeholder, title and alt values are scanned
like visible text. Sample strings left from the templates
(assets/page-template*.html, assets/flow-template.tsx) and any {{...}} fail.

The page's own CSS is every <style> rule outside the blocks build.py inlines and
outside the template's scaffold, which must match a template's byte for byte
(whitespace aside). It lays out the page around the design and never reaches
into a frame. Every var(--x) with no fallback it uses must be defined.

<main> carries data-product="win", "serve" or "both". data-canvas, set at
publish, is canvas.html next to index.html (with its canvas/ folder) or an
https link. Every data-inert="<name>"
(a control the change doesn't touch) is named in a #<x>-sources row that says
"Not part of this change". data-earned="shipped <path>:<line>" must point at a
real line.

--skip-build-shape is for the check before review, while build-shape has not run
yet. The check before publishing runs without it.

Build shapes are required. Fails when <work>/build/ is missing, unless
<work>/no-build-shape.txt gives a one-line reason to skip. When <work>/build/
exists, also fails when an option has no build-shape fragment, when a fragment's
hash no longer matches its section in <work>/page/src.html and its flow file, or
when index.html was built without the current fragment or without the switch
that hides build shapes by default.

<work>/notes/coverage.md (options-workflow.md step 5) must exist, and every
clause line in it (a list item or table row that quotes the task) must land
somewhere: a screen or state key of the page in backticks, or questions
(questions, Q<n>, Decisions needed). A backticked key the page has no screen
or state for fails. Fixtures (docs/design-memory/fixtures.md): every email
address on the page and in the snapshots uses a .example domain, and no
written date ("December 8, 2026") is in the past.

Existing pages (learned.md rules 49 and 52): the entry screen carries
data-page="<path>", and every gp-webapp component that file renders, followed
down through wrappers and through every cited component, is drawn under a cite
or named in a Built from row
"Not drawn". Every data-changed (a shipped control's words the task changes)
quotes a clause in notes/coverage.md or #questions.
"""
import hashlib
import html as htmllib
import json
import re
import shutil
import subprocess
import sys
from html.parser import HTMLParser
from pathlib import Path

sys.dont_write_bytecode = True
from option_section import FRAGMENT_HEADER, OPTION_IDS, flow_bytes, flow_file, option_hash, section_span

RECOMMEND_LABELS = ('recommended (no recommendation)', 'best option (no recommendation)', 'star (no ranking)')
BANNED = [
    (r'\u2014', 'em dash'),
    (r'\blorem ipsum\b', 'lorem ipsum'),
    (r'\[[A-Z][A-Z _-]{2,}\]', '[BRACKET] placeholder'),
    (r'\bchatbots?\b', 'chatbot (say agent)'),
    (r'\brecommended\b', 'recommended (no recommendation)'),
    (r'\bbest option\b', 'best option (no recommendation)'),
    (r'\u2605|\u2606', 'star (no ranking)'),
]
SERVE_BANNED = [r'\bvoters?\b', r'\belections?\b', r'\bballots?\b']


VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'}


def copy_doc_words():
    """The words and phrases under "## Words we do not use" in docs/product-copy.md."""
    for d in Path(__file__).resolve().parents:
        doc = d / 'docs/product-copy.md'
        if doc.exists():
            break
    else:
        sys.exit('check.py: docs/product-copy.md not found above ' + str(Path(__file__).resolve()))
    m = re.search(r'^## Words we do not use\s*\n(.*?)(?=^## |\Z)', doc.read_text(), flags=re.M | re.S)
    if not m:
        sys.exit(f'check.py: no "## Words we do not use" section in {doc}')
    first = m.group(1).strip().split('\n\n')[0]
    words = [w.strip().rstrip('.') for w in ' '.join(first.split()).split(',')]
    words += [' '.join(q.split()) for q in re.findall(r'"([^"]+)"', m.group(1))]
    words = [w for w in words if w]
    if not words:
        sys.exit(f'check.py: the "Words we do not use" list in {doc} is empty')
    return words


def strip_markup(html):
    """The page without comments, <style> and <script>, for scans that read markup."""
    html = re.sub(r'<!--.*?-->', '', html, flags=re.S)
    return re.sub(r'<(style|script)\b[^>]*>.*?</\1\s*>', '', html, flags=re.S | re.I)


def strip_sections(html, cls):
    """html without every <section class="cls"> through its matching </section>."""
    while True:
        m = re.search(rf'<section\b[^>]*\bclass="{cls}"[^>]*>', html)
        if not m:
            return html
        depth, end = 0, len(html)
        for t in re.finditer(r'<section\b|</section\s*>', html[m.start():]):
            depth += -1 if t.group().startswith('</') else 1
            if depth == 0:
                end = m.start() + t.end()
                break
        html = html[:m.start()] + html[end:]


ALLOWED_TEMPLATE_TEXT = {'Back', 'Office', 'Other states', 'Built from', 'What changes from today', 'Mutations'}


def template_samples():
    """Sample text in #option-a of the templates that a filled page must replace."""
    samples = set()
    for t in (Path(__file__).resolve().parent.parent / 'assets').glob('page-template*.html'):
        html = strip_markup(t.read_text())
        span = section_span(html, 'option-a')
        if not span:
            continue
        sec = html[span[0]:span[2]]
        for part in visible_parts(sec):
            line = ' '.join(part.split())
            if line and '{{' not in line and line not in ALLOWED_TEMPLATE_TEXT:
                samples.add(line)
    flow = (Path(__file__).resolve().parent.parent / 'assets/flow-template.tsx').read_text()
    for line in re.findall(r'>\s*([A-Z][^<>{}\n]*?)\s*<', flow) + re.findall(r'\b(?:title|body|label)[=:]\s*["\']([^"\']+)["\']', flow):
        line = ' '.join(line.split())
        if line and line not in ALLOWED_TEMPLATE_TEXT:
            samples.add(line)
    return samples


def resolve(val, defs, depth=0):
    """val with each var(--x) replaced by its first definition, recursively."""
    if depth > 20:
        return val
    return re.sub(r'var\(\s*(--[\w-]+)\s*(?:,[^()]*)?\)',
                  lambda m: resolve(defs[m.group(1)][0], defs, depth + 1).strip() if m.group(1) in defs else m.group(0),
                  val)


def quoted(a):
    # A "Today: ..." state shows a shipped screen as it ships, so its words are quoted too.
    return (a.get('id') == 'questions' or re.fullmatch(r'[a-c]-drops', a.get('id') or '') is not None
            or (a.get('data-gp-label') or '').startswith('Today:'))


class TextParser(HTMLParser):
    def __init__(self, skip_win, skip_quoted, skip_copied=False):
        super().__init__()
        self.skip_win = skip_win
        self.skip_quoted = skip_quoted
        self.skip_copied = skip_copied
        self.stack = []
        self.parts = []
        # aria-label, placeholder, title and alt read like visible text, so they follow
        # the same skips: a copied control's label is copied too.
        self.attrs = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        hidden = tag in ('script', 'style') or (
            self.skip_win and (a.get('data-product') == 'win' or 'build-shape' in (a.get('class') or '').split())
        ) or (self.skip_quoted and (tag == 'code' or quoted(a))) or (
            self.skip_copied and ('data-source' in a or 'data-earned' in a)
        )
        hidden = hidden or (bool(self.stack) and self.stack[-1])
        if not hidden:
            self.attrs += [a[k] for k in ('aria-label', 'placeholder', 'title', 'alt', 'data-gp-label') if a.get(k)]
        if tag in VOID:
            return
        self.stack.append(hidden)

    def handle_endtag(self, tag):
        if tag not in VOID and self.stack:
            self.stack.pop()

    def handle_data(self, data):
        if not (self.stack and self.stack[-1]):
            self.parts.append(data)


def visible_parts(html, skip_win=False, skip_quoted=False, skip_copied=False):
    p = TextParser(skip_win, skip_quoted, skip_copied)
    p.feed(html)
    return p.parts


def visible_text(html, skip_win=False, skip_quoted=False):
    return ' '.join(visible_parts(html, skip_win, skip_quoted))


def element_html(html, eid):
    """The element with this id, through its matching close tag."""
    m = re.search(rf'<(\w+)\b[^>]*\bid="{eid}"[^>]*>', html)
    return element_at(html, m) if m else None


def element_at(html, m):
    """The element whose start tag regex match m found, through its matching close tag."""
    tag, depth = m.group(1), 0
    for t in re.finditer(rf'<(/?){tag}\b[^>]*>', html[m.start():], flags=re.I):
        depth += -1 if t.group(1) else 1
        if depth == 0:
            return html[m.start():m.start() + t.end()]
    return html[m.start():]


INLINED = re.compile(r'/\*GP_(FLOW_CSS|FLOW_JS|BUILD_SHAPE)\*/.*?/\*GP_\1 end\*/', re.S)
SCAFFOLD = re.compile(r'/\*\s*scaffold:start\b.*?\*/(.*?)/\*\s*scaffold:end\s*\*/', re.S)
DESKTOP = re.compile(r'<!--gp-1280-->.*?<!--/gp-1280-->', re.S)
TEMPLATE = re.compile(r'<template\b[^>]*\bdata-gp-snapshot="([^"]*)"[^>]*>(.*?)</template>', re.S)


def repo_root():
    for d in Path(__file__).resolve().parents:
        if (d / 'docs/product-design.md').exists():
            return d
    sys.exit('check.py: docs/product-design.md not found above ' + str(Path(__file__).resolve()))


IMPORTERS = {}


def importers(path):
    """Files in gp-webapp and the styleguide that use the module at path: imported by its file
    name, through a folder index that re-exports it, or (a styleguide component) by an exported
    name through the @styleguide entry point, which is how gp-webapp imports most of them."""
    if path not in IMPORTERS:
        root = repo_root()
        target = root / path
        stem = re.escape(Path(path).stem)
        pats = [re.compile(rf"""from\s+['"][^'"]*/{stem}['"]""")]
        index = next((target.parent / n for n in ('index.ts', 'index.tsx') if (target.parent / n).exists()), None)
        if index and re.search(rf"""from\s+['"]\./{stem}['"]""", index.read_text(encoding='utf-8', errors='ignore')):
            pats.append(re.compile(rf"""from\s+['"][^'"]*/{re.escape(target.parent.name)}['"]"""))
        names = []
        if path.startswith('packages/styleguide/') and target.exists():
            src = target.read_text(encoding='utf-8', errors='ignore')
            names = re.findall(r'export\s+(?:const|function)\s+([A-Z]\w*)', src)
            for group in re.findall(r'export\s*\{([^}]*)\}', src):
                names += [n.split(' as ')[-1].strip() for n in group.split(',') if n.strip()[:1].isupper()]
        styleguide_import = re.compile(r"""import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]@styleguide[^'"]*['"]""")
        found = set()
        for base in ('packages/gp-webapp/app', 'packages/gp-webapp/components', 'packages/styleguide/src'):
            d = root / base
            if not d.is_dir():
                continue
            for f in [*d.rglob('*.tsx'), *d.rglob('*.ts')]:
                if 'node_modules' in f.parts or f == target or f == index:
                    continue
                try:
                    text = f.read_text(encoding='utf-8', errors='ignore')
                except OSError:
                    continue
                used = any(p.search(text) for p in pats) or (names and any(
                    re.search(rf'\b{re.escape(n)}\b', g) for g in styleguide_import.findall(text) for n in names))
                if used:
                    found.add(f.relative_to(root).as_posix())
        IMPORTERS[path] = found
    return IMPORTERS[path]


def product_file(root, path, line):
    """True when path:line is a real line in the repo (paths may be relative to gp-webapp or its app/)."""
    for base in (root, root / 'packages/gp-webapp', root / 'packages/gp-webapp/app'):
        f = base / path
        if f.is_file():
            return line <= len(f.read_text(errors='ignore').splitlines())
    return False


def resolve_import(root, from_file, spec):
    """A gp-webapp import as a repo file, or None for a package (react, the styleguide)."""
    webapp = root / 'packages/gp-webapp'
    if spec.startswith('.'):
        base = (from_file.parent / spec).resolve()
    elif spec.startswith('@shared/'):
        base = webapp / 'app/shared' / spec[len('@shared/'):]
    elif spec.startswith('@'):
        return None
    else:
        base = webapp / spec
    for ext in ('', '.tsx', '.ts', '/index.tsx', '/index.ts'):
        f = Path(str(base) + ext)
        if f.is_file() and f.suffix in ('.ts', '.tsx'):
            return f
    return None


def page_problems(oid, section, html):
    """Rule 49 in learned.md: an existing page is drawn whole. data-page="<path>" names the
    file that lays out the page; each gp-webapp component it renders is drawn (a data-source,
    a product data-mutation or another data-page cites its file, or a data-draws="<Name>" on
    the wrapper around a component that passes no data attributes on) or named in a Built from
    row that says "Not drawn" and why. lint.mjs checks that a data-draws wrapper's cite renders it."""
    root = repo_root()
    x = oid[-1]
    problems = []
    if not re.search(rf'data-gp-snapshot="{oid} screen entry"[^>]*>(?:(?!</template>).)*\bdata-page="', html, flags=re.S):
        problems.append(f'{oid}: the entry screen has no data-page="<path>": the person starts on an existing page, '
                        f'so name the file that lays it out (reference/wireframe-build.md, "Existing screens")')
    cited = set()
    for ref in re.findall(r'\bdata-(?:source|page)="([^"]+)"', section) + re.findall(
            r'\bdata-mutation="product\s+([^"\s]+)', section):
        path = ref.split(':')[0]
        for base in (root, root / 'packages/gp-webapp', root / 'packages/gp-webapp/app'):
            if (base / path).is_file():
                cited.add((base / path).resolve())
                break
    drawn = {n for v in re.findall(r'\bdata-draws="([^"]+)"', section) for n in re.split(r'[\s,]+', v) if n}
    rows = re.findall(r'<tr\b[^>]*>(.*?)</tr>', element_html(section, f'{x}-sources') or '', flags=re.S)
    not_drawn = ' '.join(' '.join(visible_text(r).split()) for r in rows if 'not drawn' in visible_text(r).lower())
    def children(f):
        """The gp-webapp components file f renders, as (name, file)."""
        src = f.read_text(encoding='utf-8', errors='ignore')
        imports = {}
        for names, spec in re.findall(r'import\s+(?:type\s+)?([^;]*?)\s+from\s+[\'"]([^\'"]+)[\'"]', src):
            for n in re.findall(r'\b([A-Z]\w*)\b', names):
                imports[n] = spec
        out = []
        # A JSX tag, not a type argument (useState<Plan>): no word character right before <.
        for name in dict.fromkeys(re.findall(r'(?<![\w.$\])])<([A-Z]\w*)[\s/>]', src)):
            child = resolve_import(root, f, imports[name]) if name in imports else None
            if child and child.suffix == '.tsx' and child.resolve() != f.resolve():
                out.append((name, child.resolve()))
        return out

    def undrawn(name, f, seen):
        """(missing, touched) for component f: touched when the design draws anything under
        it, missing the parts it leaves out (f itself when it draws nothing under it). A
        wrapper is drawn when what it renders is. A cited component is drawn, and so must
        be what it renders: citing a layout doesn't waive the cards inside it."""
        if re.search(rf'\b{re.escape(name)}\b', not_drawn) or name in drawn:
            return [], True
        if f in seen or len(seen) > 12:
            return [], f in cited
        kids = children(f)
        if not kids:
            if f in cited:
                return [], True
            # A component that draws no markup (a hook-only mount) needs no drawing.
            src = f.read_text(encoding='utf-8', errors='ignore')
            draws = re.search(r'(?<![\w.$\])])<[a-z]+[\s/>]|(?<![\w.$\])])<[A-Z]\w*[\s/>]', src)
            return ([(name, f)] if draws else []), False
        results = [undrawn(k, kf, seen | {f}) for k, kf in kids]
        missing = [p for res, _ in results for p in res]
        if f in cited:
            return missing, True
        if not any(t for _, t in results):
            return ([(name, f)] if missing else []), False
        return missing, True

    for path in sorted(set(re.findall(r'\bdata-page="([^"]+)"', section))):
        page = root / path.split(':')[0]
        if not page.is_file():
            problems.append(f'{oid}: data-page="{path}" is not a file in the repo')
            continue
        missing = []
        for name, f in children(page.resolve()):
            for n, nf in undrawn(name, f, {page.resolve()})[0]:
                missing.append(f'{n} ({nf.relative_to(root).as_posix()})')
        missing = list(dict.fromkeys(missing))
        if missing:
            problems.append(f'{oid}: {path} renders {", ".join(missing)}, which the design doesn\'t draw: copy each '
                            f'under its data-source, or name it in a #{x}-sources row "Not drawn" with why '
                            f'(learned.md rule 49)')
    return problems


LINTED = {}


def lint(flow):
    """scripts/flow/lint.mjs on one flow file: (problems, markers). The full output
    (screens, states, affected) stays in LINTED[flow]."""
    if not shutil.which('node'):
        return [f'{flow.name}: node not found, so the flow was not checked'], []
    run = subprocess.run(['node', str(Path(__file__).resolve().parent / 'flow/lint.mjs'), str(flow)], capture_output=True, text=True)
    if run.returncode:
        return [f'{flow.name}: lint.mjs failed: {run.stderr.strip()[:300]}'], []
    out = json.loads(run.stdout)
    LINTED[flow] = out
    return [f'flow/{flow.name}:{p["line"]}: {p["message"]}' for p in out['problems']], out['markers']


def scaffold_ok(page_css):
    """True when the page's scaffold matches one template's, whitespace aside."""
    mine = SCAFFOLD.search(page_css)
    if not mine:
        return False
    norm = lambda s: ' '.join(s.split())
    for t in (Path(__file__).resolve().parent.parent / 'assets').glob('page-template*.html'):
        theirs = SCAFFOLD.search(t.read_text())
        if theirs and norm(theirs.group(1)) == norm(mine.group(1)):
            return True
    return False


# Where a clause can land besides a key: a question, another clause it shares a place with,
# the whole design, or a block of the page (#brief-measure).
LANDS_ELSEWHERE = re.compile(
    r'\bquestions?\b|\bQ\d*\b|decisions needed|whole flow|every (?:screen|option)|this design'
    r'|\bsame as [A-Z]?\d+|\bas above\b', re.I)
KEYLIKE = re.compile(r'^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$')


def coverage_problems(index, html):
    """Every clause in notes/coverage.md lands on a screen or state key, or in questions."""
    path = index.resolve().parent.parent / 'notes' / 'coverage.md'
    if not path.exists():
        return [f'no {path}: list every clause of the task and where it lands (options-workflow.md step 5)']
    keys = {m.group(1) for m in re.finditer(r'data-gp-snapshot="option-[abc] (?:screen|state|affected) ([^"]+)"', html)}
    problems = []
    clauses = 0
    for n, line in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
        row = line.strip()
        if not re.match(r'^(?:[-*]|\||\d+[.)])\s', row) or re.match(r'^\|[\s:|-]*\|?$', row):
            continue
        if not re.search(r'["“][^"”]{3,}["”]', row):
            continue
        clauses += 1
        ticks = [t.strip() for t in re.findall(r'`([^`]+)`', row)]
        named = []
        for t in ticks:
            # "a:upload-failed" or "option-b editor" name a key of one option.
            key = re.sub(r'^(?:option-)?[abc][: ]', '', t)
            if KEYLIKE.match(key):
                named.append(key)
        unknown = [k for k in named if k not in keys and not k.startswith(('data-', 'aria-'))]
        for k in unknown:
            problems.append(f'coverage.md:{n}: `{k}` is not a screen or state key on the page')
        blocks = [b for b in re.findall(r'#([a-z][\w-]*)', row) if f'id="{b}"' in html]
        if not any(k in keys for k in named) and not blocks and not LANDS_ELSEWHERE.search(row):
            problems.append(f'coverage.md:{n}: the clause lands nowhere: name the screen or state key in backticks, '
                            f'or the question it became under Decisions needed')
    if not clauses:
        problems.append(f'{path} lists no quoted clause (options-workflow.md step 5)')
    return problems


MONTHS = ('January|February|March|April|May|June|July|August|September|October|November|December')


def fixture_problems(markup):
    """Emails use the reserved .example domain and no written date has passed (fixtures.md)."""
    import datetime
    problems = []
    for addr in sorted(set(re.findall(r'\b[\w.+-]+@([\w-]+(?:\.[\w-]+)+)\b', markup))):
        if not addr.lower().endswith('.example'):
            problems.append(f'email domain {addr}: use the reserved .example domain (docs/design-memory/fixtures.md)')
    today = datetime.date.today()
    for month, day, year in sorted(set(re.findall(rf'\b({MONTHS}) (\d{{1,2}}), (\d{{4}})\b', markup))):
        try:
            when = datetime.datetime.strptime(f'{month} {day} {year}', '%B %d %Y').date()
        except ValueError:
            continue
        if when < today:
            problems.append(f'{month} {day}, {year} has passed: move it to the same weekday a year later '
                            f'(docs/design-memory/fixtures.md, "Maplewood")')
    return problems


def main():
    args = sys.argv[1:]
    skip_build_shape = '--skip-build-shape' in args
    args = [a for a in args if a != '--skip-build-shape']
    if len(args) != 1:
        print(__doc__)
        sys.exit(2)
    index = Path(args[0])
    # The snapshots carry each screen at 1280 too, between <!--gp-1280--> comments.
    # Only rule 49's "is it drawn" reads that copy (desktop-only chrome); every
    # other scan reads the phone render alone, so ids and copy aren't doubled.
    full_html = index.read_text()
    html = DESKTOP.sub('', full_html)
    markup = strip_markup(html)
    text = visible_text(html, skip_quoted=True)
    attr_html = strip_markup(html)
    for eid in ['questions'] + [f'{x}-drops' for x in 'abc']:
        block = element_html(attr_html, eid)
        if block:
            attr_html = attr_html.replace(block, '')
    attrs = re.findall(r'\b(?:aria-label|placeholder|title|alt|data-gp-label)="([^"]*)"', attr_html)
    text += ' ' + ' '.join(attrs)
    problems = []
    one_design = re.search(r'<main\b[^>]*\bdata-design="one"', html) is not None

    build = index.resolve().parent.parent / 'build'
    src = index.resolve().parent / 'src.html'
    skip = index.resolve().parent.parent / 'no-build-shape.txt'
    skip_reason = skip.read_text().strip() if skip.exists() else ''
    # An empty build/ (made up front, then skipped) doesn't override the skip note.
    has_build = build.is_dir() and any(build.glob('option-*.html'))
    if not skip_build_shape and not has_build and not skip_reason:
        problems.append(
            f'no build shapes: run build-shape in UX mode, or write {skip} '
            'with one line on why this has no system change'
        )
    if has_build and not skip_build_shape:
        src_html = src.read_text() if src.exists() else ''
        if not src_html:
            problems.append(f'{build} exists but {src} is missing; build shapes are hashed against src.html')
        for oid in OPTION_IDS:
            current = option_hash(src_html, oid, src)
            if not current:
                continue
            fragment = build / f'{oid}.html'
            if not fragment.exists():
                problems.append(f'{oid} has no build shape: run build-shape in UX mode')
                continue
            header = FRAGMENT_HEADER.match(fragment.read_text())
            if not header or header.group(1) != oid:
                problems.append(f'{fragment} must start with <!-- build-shape-for: {oid} sha256:<hash> -->')
            elif header.group(2) != current:
                problems.append(f'build shape for {oid} is stale: rerun build-shape')
            elif header.group(0).strip() not in html:
                problems.append(f'index.html is missing the current build shape for {oid}: rerun build.py')
        if 'class="build-shape"' in html and 'main .build-shape { display: none; }' not in html:
            problems.append('build shapes show on the page: rerun build.py to hide them behind Show how it\'s built')

    # Copy the design writes is checked; copy a screen copies as shipped (under
    # data-source or data-earned) stays as it ships (learned.md rule 52), and a
    # banned word in it goes under "Rulebook vs code" in #questions instead.
    new_parser = TextParser(False, True, True)
    new_parser.feed(strip_markup(html))
    new_text = ' '.join(new_parser.parts) + ' ' + ' '.join(new_parser.attrs)
    asked_text = ' '.join(visible_text(element_html(html, 'questions') or '').split()).lower()
    for pat, label in BANNED:
        if one_design and label in RECOMMEND_LABELS:
            continue
        for m in re.finditer(pat, new_text, flags=re.I):
            ctx = new_text[max(0, m.start() - 30):m.end() + 30].replace('\n', ' ')
            problems.append(f'{label}: ...{ctx}...')
    for word in copy_doc_words():
        # Inflected forms count: "empowered" is "empower".
        word_re = r'\b' + re.escape(word) + r'(?:s|es|d|ed|ing|ment|ments)?\b'
        for m in re.finditer(word_re, new_text, flags=re.I):
            ctx = new_text[max(0, m.start() - 30):m.end() + 30].replace('\n', ' ')
            problems.append(f'"{word}" (docs/product-copy.md, Words we do not use): ...{ctx}...')
        if (re.search(word_re, text, flags=re.I) and not re.search(word_re, new_text, flags=re.I)
                and not re.search(word_re, asked_text, flags=re.I)):
            problems.append(f'"{word}" is in shipped copy the design copies: leave it as it ships and name it '
                            f'under "Rulebook vs code" in #questions (reference/wireframe-build.md, "Existing screens")')
    serve_text = visible_text(html, skip_win=True, skip_quoted=True)
    for pat in SERVE_BANNED:
        if re.search(pat, serve_text, flags=re.I):
            problems.append(f'found {pat} outside a data-product="win" block; wrong on a Serve screen')
    if '!' in new_text:
        problems.append('exclamation point in copy')
    elif '!' in text and 'exclamation' not in asked_text:
        problems.append('an exclamation point in shipped copy the design copies: leave it as it ships and name it '
                        'under "Rulebook vs code" in #questions')
    # A text node that is only "Drafting your email..." is the bare loading line product-design.md section 6 bans.
    # Text copied from the product (data-source) or earned is the product's own label, not a new line.
    for part in visible_parts(html, skip_quoted=True, skip_copied=True):
        line = part.strip()
        if re.fullmatch(r"[A-Z][a-z]+ing\b[^.!?\n]{0,40}(?:…|\.\.\.)", line):
            problems.append(f'bare loading line "{line}" (docs/product-design.md sections 6 and 11)')

    for bid in ('brief', 'brief-user', 'brief-problem', 'brief-solution', 'brief-data',
                'brief-measure', 'brief-entry', 'reach', 'feedback-ask', 'questions',
                'brief-sources', 'brief-not-solved', 'settled'):
        if f'id="{bid}"' not in html:
            problems.append(f'missing How we read the task block id="{bid}"')
    if re.search(r'\bopen questions?\b', text, flags=re.I):
        q = element_html(html, 'questions')
        items = re.findall(r'<li\b[^>]*>(.*?)</li>', q or '', flags=re.S)
        if not any(visible_text(i).strip() for i in items):
            problems.append('the page mentions open questions but id="questions" is missing or has no list item')

    for line in sorted(template_samples()):
        if any(' '.join(p.split()) == line for p in visible_parts(markup)):
            problems.append(f'template sample text left on the page: "{line}"')
    for left in sorted(set(re.findall(r'\{\{[^{}]*\}\}', markup))):
        problems.append(f'unfilled placeholder {left}')

    main_tag = re.search(r'<main\b[^>]*>', markup)
    product = re.search(r'\bdata-product="([^"]*)"', main_tag.group(0)) if main_tag else None
    if not product or product.group(1) not in ('win', 'serve', 'both'):
        problems.append('<main> needs data-product="win", "serve" or "both" (gp-design section 1; '
                        'reference/wireframe-build.md, "Win and Serve")')
    # data-canvas (set at publish, options-workflow.md step 10) gives the frame head its
    # Canvas button: canvas.html next to index.html, or the canvas's Claude artifact link.
    canvas = re.search(r'\bdata-canvas="([^"]*)"', main_tag.group(0)) if main_tag else None
    if canvas:
        target = canvas.group(1).strip()
        if not target:
            problems.append('<main data-canvas> is empty: set it to canvas.html or the canvas\'s link, or remove it')
        elif not re.match(r'https://', target):
            page_dir = index.resolve().parent
            if not (page_dir / target).is_file():
                problems.append(f'<main data-canvas="{target}"> but {page_dir / target} is missing: copy '
                                'screens/canvas.html and screens/canvas/ into the page folder')
            elif not (page_dir / 'canvas').is_dir():
                problems.append(f'{page_dir / "canvas"} is missing: the canvas\'s images go next to it')
    picked = re.search(r'<main\b[^>]*\bdata-picked="([abc])"', html)
    if one_design:
        oids = ['option-a']
        for extra in ('option-b', 'option-c'):
            if f'id="{extra}"' in html:
                problems.append(f'one design (data-design="one") but the page has id="{extra}"')
    elif picked:
        oids = [f'option-{picked.group(1)}']
    else:
        oids = list(OPTION_IDS)
    # flow/shared.tsx (three options): linted once; its markers count for every option
    # that imports it.
    shared = src.parent.parent / 'flow' / 'shared.tsx'
    shared_markers = []
    if shared.exists():
        shared_problems, shared_markers = lint(shared)
        problems += [f'shared: {p}' for p in shared_problems]
    for oid in oids:
        span = section_span(html, oid)
        if not span:
            problems.append(f'missing section id="{oid}"')
            continue
        x = oid[-1]
        section = html[span[0]:span[2]]
        for bid, what in (('sends', 'Sends line'), ('appendix', 'Other states appendix'),
                          ('sources', 'Built from list (docs/product-design.md section 7)'),
                          ('drops', 'What changes from today list (docs/product-design.md section 7)'),
                          ('mutations', 'Mutations list (reference/wireframe-build.md, "Mutations")')):
            if f'id="{x}-{bid}"' not in section:
                problems.append(f'{oid}: no {what} id="{x}-{bid}"')
        for mount in ('head', 'flow', 'states'):
            if f'data-gp-{mount}="{oid}"' not in section:
                problems.append(f'{oid}: no <div data-gp-{mount}="{oid}"> where the template has it')
        flow = flow_file(src, oid)
        if not flow.exists():
            problems.append(f'{oid}: no flow file {flow} (copy assets/flow-template.tsx)')
        else:
            built = re.search(rf'data-gp-flow="{oid}"[^>]*\bdata-gp-built="(sha256:[0-9a-f]+)"', section)
            current = 'sha256:' + hashlib.sha256(flow_bytes(flow)).hexdigest()
            if not built or built.group(1) != current:
                problems.append(f'{oid}: index.html was not built from the current {flow.name}: rerun build.py')
            if not re.search(rf'data-gp-snapshot="{oid} screen entry"', section):
                problems.append(f'{oid}: no snapshot of the entry screen in index.html: rerun build.py')
            flow_problems, markers = lint(flow)
            if shared_markers and re.search(r"from\s+['\"]\./shared['\"]", flow.read_text()):
                markers = markers + shared_markers
            problems += [f'{oid}: {p}' for p in flow_problems]
            # The Other states appendix shows exactly the states the flow exports: the
            # page's snapshots of them, and nothing drawn into it by hand.
            exported = LINTED.get(flow, {}).get('states') or []
            shown = re.findall(rf'data-gp-snapshot="{oid} state ([^"]+)"', section)
            shown = [htmllib.unescape(k) for k in shown]
            if exported:
                for k in sorted(set(exported) - set(shown)):
                    problems.append(f'{oid}: the state `{k}` in {flow.name} is not in the Other states appendix: rerun build.py')
                for k in sorted(set(shown) - set(exported)):
                    problems.append(f'{oid}: the Other states appendix shows `{k}`, which {flow.name} does not export: rerun build.py')
            for k, lbl in re.findall(rf'data-gp-snapshot="{oid} state ([^"]+)" data-gp-label="([^"]*)"', section):
                if not lbl.strip():
                    problems.append(f'{oid}: state `{htmllib.unescape(k)}` has no label for the Other states appendix')
            appendix = element_html(section, f'{x}-appendix') or ''
            if appendix and re.sub(r'<summary\b.*?</summary>|<div\b[^>]*\bdata-gp-states="[^"]*"[^>]*>\s*</div>|<[^>]+>|\s+', '',
                                   appendix, flags=re.S):
                problems.append(f'{oid}: #{x}-appendix holds more than Other states and its mount; every state comes '
                                f'from {flow.name} states')
            # Every mutation and gap marker is quoted in the Mutations list.
            listed = ' '.join(visible_text(element_html(section, f'{x}-mutations') or '').split()).lower()
            for m in markers:
                if m['kind'] in ('product', 'no-component', 'gap') and ' '.join(m['text'].split()).lower() not in listed:
                    problems.append(f'{oid}: flow/{flow.name}:{m["line"]}: the {m["kind"]} marker "{m["text"]}" has no row '
                                    f'in #{x}-mutations quoting it')
            # A proposal goes through docs/product-design.md section 7: an existing C-xx entry in
            # docs/product-design-gaps.md, or a question for the designer under Decisions needed.
            asked = ' '.join(visible_text(element_html(html, 'questions') or '').split()).lower()
            gaps_doc = (repo_root() / 'docs' / 'product-design-gaps.md').read_text(encoding='utf-8')
            for m in markers:
                if m['kind'] not in ('no-component', 'gap'):
                    continue
                prop = re.search(r';\s*proposes\s+(.+)$', m['text'], flags=re.S)
                if not prop:
                    continue
                what = ' '.join(prop.group(1).split()).rstrip('.').strip()
                ids = re.findall(r'\bC-\d+\b', what)
                if ids:
                    for cid in ids:
                        if not re.search(rf'\b{cid}\b', gaps_doc):
                            problems.append(f'{oid}: flow/{flow.name}:{m["line"]}: {cid} is not in docs/product-design-gaps.md')
                elif what.lower() not in asked:
                    problems.append(f'{oid}: flow/{flow.name}:{m["line"]}: the proposal "{what}" is not under Decisions '
                                    f'(#questions); the designer decides a new component (docs/product-design.md section 7)')
            # A shipped control whose words change (data-changed) quotes the task clause that
            # asks for it, as coverage.md or Decisions needed has it (learned.md rule 52).
            coverage = index.resolve().parent.parent / 'notes' / 'coverage.md'
            task_words = ' '.join((coverage.read_text(encoding='utf-8') if coverage.exists() else '').split()).lower()
            for m in markers:
                if m['kind'] != 'changed':
                    continue
                quote = ' '.join(m['text'].split()).strip('"“”').lower()
                if quote not in task_words and quote not in asked:
                    problems.append(f'{oid}: flow/{flow.name}:{m["line"]}: data-changed="{m["text"]}" quotes no clause in '
                                    f'notes/coverage.md or #questions: leave the shipped control as it is, or ask '
                                    f'under Decisions needed (learned.md rule 52)')
        full_span = section_span(full_html, oid)
        problems += page_problems(oid, full_html[full_span[0]:full_span[2]], full_html)
        # A change to a component other screens use reaches all of them: the What changes
        # row names its file, and the change is asked under Decisions needed.
        drops = visible_text(element_html(section, f'{x}-drops') or '')
        asked_q = ' '.join(visible_text(element_html(html, 'questions') or '').split()).lower()
        for path in sorted(set(re.findall(r'packages/[\w./@-]+\.tsx?\b', drops))):
            users = importers(path)
            stem = Path(path).stem.lower()
            if len(users) >= 2 and stem not in asked_q and path.lower() not in asked_q:
                problems.append(f'{oid}: #{x}-drops changes {path}, which {len(users)} other files use; '
                                f'ask it under Decisions needed (#questions), naming the screens it also changes')
        # Every inert control (data-inert="<name>") is named in a Built from row "Not part of this change".
        rows = re.findall(r'<tr\b[^>]*>(.*?)</tr>', element_html(section, f'{x}-sources') or '', flags=re.S)
        not_part = ' '.join(' '.join(visible_text(r).split()).lower() for r in rows
                            if 'not part of this change' in visible_text(r).lower())
        for name in sorted(set(re.findall(r'\bdata-inert="([^"]*)"', strip_sections(strip_markup(section), 'build-shape')))):
            name = ' '.join(htmllib.unescape(name).split())
            if not name:
                problems.append(f'{oid}: data-inert="" needs the control\'s name as its Built from row says it')
            elif name.lower() not in not_part:
                problems.append(f'{oid}: data-inert="{name}" is not named in a Built from row "Not part of this change" '
                                f'in #{x}-sources (reference/wireframe-build.md, "Every option must have")')

    styles = '\n'.join(re.findall(r'<style\b[^>]*>(.*?)</style>', html, flags=re.S | re.I))
    page_css = INLINED.sub('', styles)
    if not scaffold_ok(page_css):
        problems.append('the scaffold (/* scaffold:start */ to /* scaffold:end */) differs from the template\'s; keep it as the template has it')
    own_css = SCAFFOLD.sub('', page_css)
    for sel, _ in re.findall(r'([^{}<>]+)\{([^{}]*)\}', re.sub(r'/\*.*?\*/', '', own_css, flags=re.S)):
        if re.search(r'data-gp-|gp-frame|\[data-slot', sel):
            problems.append(f'page CSS "{sel.strip()[:60]}" reaches into the design; draw it in the flow file instead')
    own_style_attrs = ';'.join(re.findall(r'\bstyle="([^"]*)"', TEMPLATE.sub('', markup)))
    css_all = re.sub(r'/\*.*?\*/', '', styles, flags=re.S)
    defs = {}
    for name, val in re.findall(r'(--[\w-]+)\s*:\s*([^;{}]*)', css_all):
        defs.setdefault(name, []).append(val)
    todo = [n for prop, val in re.findall(r'(?<![\w-])([a-z][\w-]*)\s*:\s*([^;{}]*)', re.sub(r'/\*.*?\*/', '', page_css, flags=re.S) + ';' + own_style_attrs)
            for n in re.findall(r'var\(\s*(--[\w-]+)\s*\)', val)]
    seen = set()
    while todo:
        name = todo.pop()
        if name in seen:
            continue
        seen.add(name)
        if name not in defs:
            problems.append(f'var({name}) is never defined in the built page: use a token from design-tokens.css or tailwind-theme.css')
            continue
        for val in defs[name]:
            todo += re.findall(r'var\(\s*(--[\w-]+)\s*\)', val)

    # data-earned="shipped <path>:<line>" earns secondary text copied as shipped; the line must exist.
    for earned in re.findall(r'\bdata-earned="shipped\s+(\S+):(\d+)\s*"', markup):
        if not product_file(repo_root(), earned[0], int(earned[1])):
            problems.append(f'data-earned="shipped {earned[0]}:{earned[1]}" is not a line in the repo')
    for m in re.finditer(r'<svg\b[^>]*>(.*?)</svg>', markup, flags=re.S | re.I):
        if not re.search(r'<(path|circle|rect|line|polyline|polygon|ellipse)\b', m.group(1)):
            problems.append('blank icon: <svg> with no shapes')
    if re.search(r'id="option-d"', html):
        problems.append('more than three options')
    if '<iframe' in markup.lower():
        problems.append('iframe (the Vercel comment toolbar cannot see inside)')
    if re.search(r'href=["\']#["\']', markup):
        problems.append('href="#" dead link')
    if re.search(r'href=["\']mailto:', markup):
        problems.append('mailto link (use an in-page panel)')
    for url in re.findall(r'(?:src|href)=["\'](https?://[^"\']+)', markup):
        problems.append(f'external request: {url}')
    own_js = INLINED.sub('', '\n'.join(re.findall(r'<script\b[^>]*>(.*?)</script>', html, flags=re.S | re.I)))
    if re.search(r'\b(fetch|XMLHttpRequest)\s*\(', own_js):
        problems.append('network call in script')

    page_only = TEMPLATE.sub('', markup)
    ids = re.findall(r'\bid="([^"]+)"', page_only)
    for dup in sorted({i for i in ids if ids.count(i) > 1}):
        problems.append(f'duplicate id: {dup}')
    for key, body in TEMPLATE.findall(markup):
        inner = re.findall(r'\bid="([^"]+)"', body)
        for dup in sorted({i for i in inner if inner.count(i) > 1}):
            problems.append(f'duplicate id in {key}: {dup}')
        clash = sorted(set(inner) & set(ids))
        if clash:
            problems.append(f'{key} reuses page ids: {", ".join(clash)}')
    for target in re.findall(r'href="#([^"]+)"', page_only):
        if target not in ids:
            problems.append(f'link to missing id: #{target}')
    if len(full_html) > 5 * 1024 * 1024:
        problems.append('page over 5 MB')
    problems += coverage_problems(index, html)
    problems += fixture_problems(markup)

    if problems:
        # One line per problem, with a count when the same one repeats (a hidden
        # popover rendered on every screen).
        counts = {}
        for p in problems:
            counts[p] = counts.get(p, 0) + 1
        print('\n'.join(f'- {p}' + (f' (x{n})' if n > 1 else '') for p, n in counts.items()))
        sys.exit(1)
    print('ok')


if __name__ == '__main__':
    main()
