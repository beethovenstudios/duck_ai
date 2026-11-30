// words.js: the plugin's own sentences. They are the sections of prompts/system/duck_ai.en.xml, read once through the
// host's asset.read, so the sentence a status or an error says and the section a dialog names are one text.

const BOOK = "prompts/system/duck_ai.en.xml";
let book = null;

/** The book's text; empty when the host does not give it. */
function bookText() {
  if (book === null) {
    const read = bvn.call("asset.read", { path: BOOK });
    book = read && read.ok && read.result && typeof read.result.text === "string" ? read.result.text : "";
  }
  return book;
}

/** The sentence of section @p id; the id itself when the book has no such section. */
export function section(id) {
  const text = bookText();
  const open = text.indexOf('id="' + id + '"');
  if (open < 0) {
    return id;
  }
  const from = text.indexOf("<p>", open);
  const to = text.indexOf("</p>", from);
  if (from < 0 || to < 0) {
    return id;
  }
  return text
    .slice(from + 3, to)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
