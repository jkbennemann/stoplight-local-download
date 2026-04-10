# Stoplight Documentation Downloader

Download complete documentation from any Stoplight-hosted API docs site, browse it offline with a built-in navigator, and generate AI/RAG-ready output for tools like Claude Code, GitHub Copilot, and Cursor.

## Features

- **Download** all pages (guides, API endpoints, schemas) from any `*.stoplight.io` docs site
- **Navigator** — self-contained HTML file with sidebar, search, and multi-project support
- **RAG output** — CLAUDE.md index + chunked JSON for AI tools (Claude Code, Cursor, vector DBs)
- **Images** embedded as base64 in the navigator for full offline support
- **Generic** — works with any public Stoplight documentation site

---

## Quick Start (Step-by-Step)

This section walks you through everything from scratch. No prior experience needed.

### Step 1: Install Node.js

If you don't have Node.js installed yet:

- **Mac**: `brew install node` (if you have Homebrew) or download from https://nodejs.org
- **Windows**: Download from https://nodejs.org and run the installer
- **Verify**: Open a terminal and run `node --version` — you should see `v18` or higher

### Step 2: Clone and set up the project

```bash
git clone <repo-url>
cd stoplight-download
npm install
npx playwright install chromium
```

> `npm install` installs dependencies. The last command downloads the Chromium browser (~165 MB) that the tool uses internally — it does NOT install Chrome on your system.

### Step 3: Download a Stoplight documentation site

Find the URL of the Stoplight docs you want to download. It looks like:
`https://something.stoplight.io/docs/project-name`

```bash
# Mac / Linux
./stoplight download "https://iubenda.stoplight.io/docs/integrations-api" -o ./docs/iubenda

# Windows
stoplight download "https://iubenda.stoplight.io/docs/integrations-api" -o ./docs/iubenda
```

> On first run, the wrapper will auto-install dependencies if needed.

This will take 1-3 minutes depending on the size. You'll see a progress bar for each page.

### Step 4: Generate the offline navigator

```bash
./stoplight nav ./docs/iubenda -o ./docs/iubenda/navigator.html
```

Now **double-click** `docs/iubenda/navigator.html` to open it in your browser. No server needed — everything is embedded in one file. You can share this HTML file with anyone.

### Step 5: Generate AI/RAG output

```bash
./stoplight rag ./docs/iubenda -o ./docs/iubenda
```

This creates files optimized for AI tools (see "Using with AI Tools" below).

---

## Working with Multiple Stoplight Projects

If your team uses multiple Stoplight documentation sites, you can download them all and create a unified navigator.

### Download each project into a shared parent folder

```bash
# Create a folder for all your docs
mkdir -p docs

# Download each project
./stoplight download "https://iubenda.stoplight.io/docs/integrations-api" -o ./docs/iubenda-api
./stoplight download "https://meta.stoplight.io/docs/platform" -o ./docs/stoplight-platform
./stoplight download "https://yourorg.stoplight.io/docs/your-project" -o ./docs/your-project
```

### Generate a single navigator for all projects

```bash
./stoplight nav ./docs -o ./docs/navigator.html
```

This creates **one HTML file** with a **dropdown selector** at the top of the sidebar to switch between projects. Share this single file with your team.

### Generate RAG output for all projects

```bash
./stoplight rag ./docs -o ./docs
```

This creates a single `CLAUDE.md` and `rag/` folder covering all projects.

---

## Using with AI Tools

After downloading and running the `rag` command, your docs are ready for AI consumption.

### Claude Code

Claude Code can read local files directly. Point it at your downloaded docs:

```bash
# Navigate to your docs directory
cd docs/iubenda-api

# Start Claude Code — it will automatically read CLAUDE.md for context
claude
```

Or reference the docs from any project by adding to your project's `CLAUDE.md`:

```markdown
## API Documentation
See /path/to/docs/iubenda-api/CLAUDE.md for the full iubenda API reference.
The flat documentation files are in /path/to/docs/iubenda-api/rag/flat/
```

Then in Claude Code you can ask things like:
- *"Read the iubenda API docs and explain how to create a new user"*
- *"Based on the API docs in rag/flat/, write code to integrate the pricing package endpoint"*
- *"What authentication method does the iubenda API use?"*

### GitHub Copilot

Copilot uses files in your workspace for context. To give it access to API docs:

1. **Copy the flat text files into your project** (or symlink them):
   ```bash
   # Option A: Copy into your project
   cp -r docs/iubenda-api/rag/flat/ ./my-project/api-docs/

   # Option B: Symlink (no disk space wasted)
   ln -s /path/to/docs/iubenda-api/rag/flat/ ./my-project/api-docs
   ```

2. **Open the relevant files in VS Code** — Copilot uses open files and nearby files as context

3. **Reference docs in comments**:
   ```typescript
   // See api-docs/iubenda-api/u6fgmflpr94jl-create-a-new-user.txt for API details
   async function createUser(name: string, email: string) {
     // Copilot will use the referenced doc for better suggestions
   }
   ```

4. **Use Copilot Chat** — open a doc file and ask: *"Based on this API documentation, generate a TypeScript client"*

### Cursor

Cursor has built-in docs indexing:

1. **Add docs folder to your project** — place the `rag/flat/` files in your workspace
2. **Use `@Docs` in Cursor Chat** — reference the files directly
3. **Or use Cursor's "Add Context"** button to include specific doc files in your prompt

### Claude Desktop (via Projects)

1. **Upload `CLAUDE.md`** to a Claude Project as project knowledge
2. **Upload key flat text files** from `rag/flat/` that are most relevant
3. Claude will use these as persistent context across conversations

### Vector Databases (Pinecone, Chroma, Weaviate, etc.)

Import `rag/chunks.json` into your vector database:

```python
import json

with open("docs/iubenda-api/rag/chunks.json") as f:
    chunks = json.load(f)

for chunk in chunks:
    # Each chunk has: id, content, metadata (source, pageTitle, pageType)
    your_vector_db.upsert(
        id=chunk["id"],
        text=chunk["content"],
        metadata=chunk["metadata"]
    )
```

Each chunk is ~1,000-3,000 characters with metadata for filtering by project, page type, or section.

---

## Command Reference

All commands work with both the wrapper script and npx:

```bash
./stoplight <command>              # Mac/Linux wrapper (recommended)
stoplight <command>                # Windows wrapper
npx tsx src/index.ts <command>     # Direct (works everywhere)
```

### `download` — Download a Stoplight docs site

```bash
./stoplight download <url> [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `-o, --output <dir>` | Output directory | `./output` |
| `-v, --verbose` | Show detailed logs | off |
| `--no-headless` | Show browser window | off |

### `nav` — Generate offline HTML navigator

```bash
./stoplight nav [dir] [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `[dir]` | Directory with downloaded docs | `./output` |
| `-o, --output <file>` | Output HTML file | `./navigator.html` |

### `rag` — Generate AI/RAG-ready output

```bash
./stoplight rag [dir] [options]
```

| Option | Description | Default |
|--------|-------------|---------|
| `[dir]` | Directory with downloaded docs | `./output` |
| `-o, --output <dir>` | Output directory | `.` |

---

## Output Structure

```
docs/my-project/
├── INDEX.md                # Table of contents (Markdown)
├── docs/                   # Guide/article pages (Markdown)
├── api-reference/          # API endpoints and schemas (Markdown)
├── api-specs/              # Raw OpenAPI spec (JSON)
├── html/                   # Original HTML from Stoplight (for navigator)
├── images/                 # Downloaded images
│
├── navigator.html          # Self-contained browsable docs  (after 'nav')
│
├── CLAUDE.md               # AI/LLM index file              (after 'rag')
└── rag/
    ├── flat/               # Clean text files, one per page
    └── chunks.json         # Semantic chunks for vector DBs
```

---

## How It Works

1. **Discovery** — launches a headless browser, navigates to the Stoplight docs URL, and intercepts the SPA's API calls to discover the table-of-contents and content endpoints
2. **Fetch** — downloads all pages via the discovered API (fast — no browser rendering per page)
3. **Write** — saves Markdown files with frontmatter + original HTML for high-fidelity rendering
4. **Navigator** — reads all files, renders content, embeds images as base64, outputs a single HTML
5. **RAG** — splits content into semantic chunks with metadata for AI consumption

## Troubleshooting

**"Failed to discover any pages"**
The discovery phase is timing-sensitive. Just run the command again — it usually works on retry.

**Images missing in navigator**
Re-download with `-v` to see which images failed. Some external CDN images may be unreachable.

**Large navigator file (10-30 MB)**
This is expected for docs with many images. All content + images are embedded as base64 for offline use. Modern browsers handle this fine.

**Permission denied on `./stoplight`** (Mac/Linux)
Run `chmod +x ./stoplight` to make the wrapper executable.

**Command not found / npx tsx errors**
Make sure you ran `npm install` in the project directory first. Or use the `./stoplight` wrapper which auto-installs on first run.
