// Plan notes as safe markdown (spec §9.2: notes are free text such as stop signals).
//
// Why hand-written instead of a library: the notes need only a small subset (headings,
// paragraphs, bullet and numbered lists, **bold**, *italic*, line breaks), and building React
// elements directly means there is no HTML string anywhere: whatever the text contains, raw HTML
// included, React renders it as text. No `dangerouslySetInnerHTML`, no sanitiser to trust, and
// no links (so no `javascript:` URLs). Anything outside the subset simply shows as written.
import type { ReactNode } from "react";

type Block =
  | { kind: "heading"; depth: number; text: string }
  | { kind: "paragraph"; lines: string[] }
  | { kind: "list"; ordered: boolean; items: string[] };

const HEADING = /^(#{1,3})\s+(.*)$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

function parse(source: string): Block[] {
  const blocks: Block[] = [];
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    const last = blocks.at(-1);
    const heading = HEADING.exec(line);
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (line.trim() === "") {
      blocks.push({ kind: "paragraph", lines: [] }); // a blank line ends the block
    } else if (heading) {
      blocks.push({ kind: "heading", depth: heading[1]!.length, text: heading[2]! });
    } else if (bullet || numbered) {
      const ordered = !bullet;
      const text = (bullet ?? numbered)![1]!;
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(text);
      else blocks.push({ kind: "list", ordered, items: [text] });
    } else if (last?.kind === "paragraph") {
      last.lines.push(line);
    } else {
      blocks.push({ kind: "paragraph", lines: [line] });
    }
  }
  return blocks.filter((b) => b.kind !== "paragraph" || b.lines.length > 0);
}

/** **bold** and *italic* inside a line; everything else is plain text. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g).map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (/^\*[^*\s][^*]*\*$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

/** One line without its marks, for a place that has room for words only. */
export function plainText(line: string): string {
  const match = HEADING.exec(line) ?? BULLET.exec(line) ?? NUMBERED.exec(line);
  const words = match ? match.at(-1)! : line;
  return words
    .replace(/\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*/g, "$1$2")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim();
}

interface MarkdownProps {
  source: string;
  /** The level "#" and "##" headings get, to fit the page's outline ("###" is one deeper). */
  headingLevel?: 2 | 3 | 4;
  className?: string;
}

export function Markdown({ source, headingLevel = 3, className }: MarkdownProps) {
  return (
    <div className={["markdown", className].filter(Boolean).join(" ")}>
      {parse(source).map((block, i) => {
        if (block.kind === "heading") {
          const level = Math.min(6, headingLevel + Math.max(0, block.depth - 2));
          const Heading = `h${level}` as "h3";
          return <Heading key={i}>{inline(block.text)}</Heading>;
        }
        if (block.kind === "list") {
          const List = block.ordered ? "ol" : "ul";
          return (
            <List key={i}>
              {block.items.map((item, j) => (
                <li key={j}>{inline(item)}</li>
              ))}
            </List>
          );
        }
        return (
          <p key={i}>
            {block.lines.map((line, j) => (
              <span key={j}>
                {j > 0 && <br />}
                {inline(line)}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}
