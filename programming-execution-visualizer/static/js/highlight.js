// Python の簡易シンタックスハイライト(1行ずつ DOM を生成する)。
// 他言語を追加するときは RULES に言語ごとのキーワード等を追加する。
import { h } from "./dom.js";

const RULES = {
  python: {
    keywords: new Set(("False None True and as assert async await break class continue def del elif else except " +
      "finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case").split(" ")),
    builtins: new Set(("print input len range int float str list dict set tuple bool abs min max sum sorted " +
      "enumerate zip map filter round type isinstance super self").split(" ")),
    comment: "#",
  },
  java: {
    keywords: new Set(("abstract boolean break byte case catch char class continue default do double else enum extends " +
      "final finally float for if implements import int interface long new null package private protected public " +
      "return short static super switch this throw throws try void while true false var").split(" ")),
    builtins: new Set(["System", "String", "Math", "Integer", "ArrayList", "HashMap", "List", "Map"]),
    comment: "//",
  },
};

const TOKEN_RE = /("""|'''|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_]*|\s+|.)/g;

export function highlightLines(code, language = "python") {
  const rules = RULES[language] || RULES.python;
  const lines = code.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  let inTriple = null;
  return lines.map((line) => {
    const frag = document.createDocumentFragment();
    let rest = line;
    if (inTriple) {
      const end = rest.indexOf(inTriple);
      if (end === -1) {
        frag.append(h("span", { class: "tok-str", text: rest }));
        return frag;
      }
      frag.append(h("span", { class: "tok-str", text: rest.slice(0, end + 3) }));
      rest = rest.slice(end + 3);
      inTriple = null;
    }
    const tokens = rest.match(TOKEN_RE) || [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === '"""' || t === "'''") {
        const remain = tokens.slice(i + 1).join("");
        const end = remain.indexOf(t);
        if (end === -1) {
          frag.append(h("span", { class: "tok-str", text: t + remain }));
          inTriple = t;
        } else {
          frag.append(h("span", { class: "tok-str", text: t + remain.slice(0, end + 3) }));
          const after = remain.slice(end + 3);
          frag.append(...Array.from(highlightLines(after, language)[0]?.childNodes || []));
        }
        break;
      }
      if (rest.startsWith(rules.comment, tokens.slice(0, i).join("").length) && t.startsWith(rules.comment[0])) {
        frag.append(h("span", { class: "tok-com", text: tokens.slice(i).join("") }));
        break;
      }
      if (t[0] === '"' || t[0] === "'") frag.append(h("span", { class: "tok-str", text: t }));
      else if (/^\d/.test(t)) frag.append(h("span", { class: "tok-num", text: t }));
      else if (rules.keywords.has(t)) frag.append(h("span", { class: "tok-kw", text: t }));
      else if (rules.builtins.has(t)) frag.append(h("span", { class: "tok-bi", text: t }));
      else frag.append(document.createTextNode(t));
    }
    return frag;
  });
}
