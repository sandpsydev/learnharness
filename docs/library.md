# The PDF library (medical fork, Phase 6)

Settings → Library lets the learner import PDFs (lecture slides, textbooks) and SlideScribe lecture notes. The prober, teacher and practice agents search them with `library_search` and `library_read` and cite what they use as `book p.N` (a lecture note: `<lecture title>, slide N`). The build plan is [`medical-spec.md`](medical-spec.md) Phase 6.

## What lives where

| Piece | File |
|---|---|
| Shapes the UI and stores share | `src/core/contracts/library.ts` |
| Pure brain: chunking, SlideScribe parser, BM25, vector ranking, rank fusion, citations | `src/core/library.ts` |
| Storage port + fs adapter (`data/library/<bookId>/`) | `src/core/ports.ts` (`LibraryStore`), `src/store/library.ts` |
| Page text, image counts and outline through the existing `pdf-ops` | `src/agent/subagents/pdf-ops.ts` (`readPdfBook`) |
| Indexer (reading → optional vision → chunks → embeddings) | `src/agent/library/indexer.ts` |
| Vision pass (ChatGPT describes image-heavy pages) | `src/agent/library/vision.ts` |
| Local embedding model | `src/agent/library/local-embedder.ts` |
| Hybrid searcher (keyword + meaning) | `src/agent/library/searcher.ts` |
| The two agent tools | `src/agent/tools/library.ts` |
| Import runs, queue, vision/embedder wiring | `src/server/library.ts` |
| HTTP | `app/api/library/**` |
| Settings UI | `components/settings/library-section.tsx` |
| Mention links and the crop page | `src/core/page-cites.ts`, `src/core/mention-links.ts`, `src/core/page-regions.ts`, `src/server/library-crops.ts`, `components/cite-page.tsx` |
| Prompt text | `src/agent/prompts/shared/35-library.md`, `src/agent/prompts/teacher/07-library.md` |

## On disk

`data/library/<bookId>/` holds the library's own copy of the PDF (`source.pdf`), the SlideScribe note when there is one (`note.md`), `book.json` (the record, with live progress), `chunks.jsonl`, and `vectors.f32` (one unit vector per chunk, optional). Moving or renaming the original files never breaks a citation.

## Indexing

1. **Reading** — one pdfjs pass: line-aware page text, painted-image counts, the outline (TOC).
2. **Vision (only if the learner chose it for that PDF)** — pages with a painted image and little text, or a few drawn labels, are rendered and described by the vision slot's model (the ChatGPT sign-in). Capped at 300 pages per book. The description is stored under `[Image description — AI read, verify]`. Five failures in a row stop the pass; the rest is indexed as text and the book says so.
3. **Chunking** — one chunk per page (a long page splits on line boundaries, ~1400 characters); each chunk carries its outline path as `section`. SlideScribe notes: one chunk per `## Slide N:` section, no vision pass.
4. **Embeddings** — the local model embeds each chunk. If the model can't load (first run offline) the book is still **ready** with keyword search and a notice; "Retry search model" rebuilds only the vectors.

Books index one at a time. A book left `indexing` by a process that died is shown as interrupted, with Retry.

## Search

Keyword (BM25, pooled statistics across books) and meaning (cosine over the vectors) rankings are fused with reciprocal-rank fusion. Meaning hits under cosine 0.5, or more than 0.12 below the best, are dropped, so an unrelated query returns nothing rather than the nearest junk. Search never triggers the model download: it uses the embedder only when the model files are already on disk.

## SlideScribe notes

The parser matches `slidescribe/assemble.py`: frontmatter (`title`, `course`, `source_pdf`, `slide_count`, …), `## Slide N: title` sections, an optional `## Extra from the lecture`, and a trailing `## Run notes` that is not indexed. `source_pdf` is only a file name, so the importer takes the PDF from the same file picker, or asks for it by name. The note's `⚠` and `(AI read — verify)` marks are detected per chunk and printed next to the passage whenever it is returned. Notes never touch the knowledge graph.

## The local embedding model

`BAAI/bge-small-en-v1.5`, int8 ONNX export (`Xenova/bge-small-en-v1.5` at a pinned revision), MIT license, 384 dimensions, ~34 MB weights + 0.7 MB tokenizer. Runtime: `onnxruntime-node` (native) with `@huggingface/tokenizers` (pure JS), CLS pooling, L2-normalised; queries get bge's instruction prefix. The files are downloaded once from the pinned revision, checked against SHA-256 hashes in `EMBEDDING_MODEL`, and cached in `data/models/`; after that nothing touches the network. Tests never download weights: they use a fake embedder, and a live test runs only when `LH_LIVE_EMBED_DIR` points at a downloaded model.

## Library mentions are links to a cropped picture (owner request 2026-12-31, redesigned the same day)

When the teacher's text mentions a page, a figure or a table of a library book as plain text (`Nelson 22nd p.1982`, `Nelson Fig. 379.1 (p.2970)`, `(Nelson Fig. 210.4, near p.1983)`, `See Nelson Fig. 210.4`, `Wexford Table 27.2`, `Acute abdomen, slide 7`), the mention becomes a **blue link in place**. Nothing is drawn under the message. A click opens a new tab at `/cite?b=<book>&p=<pages>&f=<figure:210.4,table:27.2>&q=<the sentence>` that shows only what the sentence relies on (the figure or table with its caption, or the supporting paragraph with its heading), the book name and page, and an **Open full page** link. Code only: no prompt change.

- **The page number is the PDF page** (the number the library's search, reader and citations all use). There is no printed-number layer.
- **Which book.** The words before the mention, back to the start of the clause, are matched to the library's titles (plural and possessive "s" ignored, generic words like "textbook" never count). A stated edition breaks a tie between editions; a lecture is named by two words of its title. A page with no name takes the book the same paragraph or bullet named last; a figure or table with no page takes it only from the same sentence. A mention that cannot be tied to one library book stays plain text. Rules: `src/core/page-cites.ts` (`findLibraryMentions`), the markdown step: `src/core/mention-links.ts`, the link component: `components/library-mentions.tsx`.
- **Nothing is worked out until the link is opened.** The crop page asks `GET /api/library/crop` (JSON: one item per page, each a crop or the full page) and loads each picture from `GET /api/library/crop/<book>/<page>/<hash>`. A quiet loading line shows meanwhile. Old lessons pick this up with no record change.
- **How the box is found (free first).** `src/agent/library/page-layout.ts` reads each page with pdfjs (text lines with boxes and sizes, painted pictures, drawn shapes). `src/core/page-regions.ts` turns that into columns, paragraph and heading blocks, and captioned figure and table objects (caption lines such as "Fig. 3.2", "FIGURE 18-8", "Table 4.1", the picture or table body next to it, labels, footnotes), then picks the object named by number, or else the block whose words best cover the sentence. The box is a real left/right/top/bottom box, so a figure in one column of a two-column page never carries the other column. A finishing step takes in any line or picture the box would slice, and adds up to five points of air that never reaches the next line.
- **A figure named by number** is found on the cited page, then up to three pages either side ("near p.1983" is honoured), then anywhere in the book by its own number (the book's text is searched for the caption). A cited page that does not carry a named figure is left out when the figure was found elsewhere.
- **When the free pass is not sure** (no caption, weak word overlap, a box that would slice a picture, a scanned page with no text layer) the page is shown **once** to the vision slot's model (`pdfReader` role, the model already set up for the library's vision pass; no new service, key or login) with the sentence, and it answers with a rough box. The code snaps that box outward to whole lines and pictures (or to the page's own captioned figure or table when most of it is inside). One look per page and sentence, kept. A look that fails is not kept, so the next click may succeed. With no vision model available, or when the model finds nothing, the crop page says in one line that it could not tell which part is meant and shows the whole page (only there, never in the lesson). Lectures (slide decks) always show the whole slide.
- **Readable on a phone.** A crop is drawn at 150 to 300 dpi so that it is about 1150 pixels wide; the page picture stays at 110 dpi.
- **Kept beside the book** in `data/library/<bookId>/`: `layout/<page>.json` (the page's layout), `crops/<page>-<key>.json` (the decision) and `crops/<page>-<hash>.png`. They go with the book. Drawing goes through the same single render queue as the page pictures (`inQueue` in `src/server/library-pages.ts`).
- **Figure cards** (the teacher's `figure` tool) that choose a library page now show the same box crop, through the same code (`cropPagePicture` in `src/server/library-crops.ts`, handed to the figure finder as `library.cropPage`), and fall back to the page (or the finder's own band) when no box is found with confidence.
- **Where it lives.** `GET /api/library/pages/<book>/<page>` (the whole page, used by "Open full page") and `GET /api/library/pages` (the light book list) are unchanged. UI: `app/cite/page.tsx` and `components/cite-page.tsx`.

## Seams for later work

- **Anki generator**: wired. Settings → Library → *Make Anki cards…* on a ready book takes an outline section or a page range (at most 60 pages) and opens the Anki review panel. `libraryMaterial(reader, origin)` in `src/server/anki.ts` reads the pages through `reader.read` under their citation headers, and the card maker is given `libraryTools({ reader })`.
- **Agents**: `ProberToolContext`, `TeacherToolContext` and `PracticeToolContext` each take an optional `library` context; `chat-handler.ts` passes it only while the library has a searchable book. A user toggle `agent.tools.library_search = false` (or `library_read`) removes a tool through the existing generic tool filter.
