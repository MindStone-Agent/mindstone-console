/** Diagrams for the browser harness. Every remote address is on `REMOTE_HOST`. */
export const REMOTE_HOST = 'images.remote.example';
const R = `https://${REMOTE_HOST}`;

/** Forms that make mermaid request another host while it lays the diagram out. */
export const REMOTE_DIAGRAMS: Record<string, string> = {
  actorIconSemicolon: `sequenceDiagram\n  participant A\n  properties A: {"icon": "${R}/semi.png"};\n  A->>A: hi`,
  actorIconHash: `sequenceDiagram\n  participant A\n  properties A: {"icon": "${R}/hash.png"} #c\n  A->>A: hi`,
  actorIconStatementAfter: `sequenceDiagram\n  participant A\n  properties A: {"icon": "${R}/semi2.png"}; A->>A: hi`,
  actorIconCarriageReturns: `sequenceDiagram\r  participant A\r  properties A: {"icon": "${R}/cr.png"}\r  A->>A: hi`,
  imageNextLine: `flowchart TD\n  A@{\n    img:\n      "${R}/nextline.png"\n    label: x\n    h: 40\n  }`,
  imageExplicitKey: `flowchart TD\n  A@{\n    ? img\n    : ${R}/explicit.png\n    label: x\n    h: 40\n  }`,
  imageBehindComment: `flowchart TD\n  A@{\n    img: #c\n      ${R}/comment.png\n    label: x\n    h: 40\n  }`,
  cssQuotedUrl: `stateDiagram-v2\n  A --> B\n  classDef c background-image:url('${R}/q)x.png')\n  class A c`,
  imageShape: `flowchart TD\n  A@{ img: "${R}/shape.png", label: "x", h: 40, constraint: "on" }\n  A --> B`,
  actorIcon: `sequenceDiagram\n  participant A\n  properties A: {"icon": "${R}/icon.png"}\n  A->>A: hi`,
  cssUrl: `stateDiagram-v2\n  A --> B\n  classDef c background-image:url(${R}/css.png)\n  class A c`,
  longHostList: `flowchart TD\n  A@{ img: "https://first-very-long-host-name-for-wrapping.images.remote.example/a.png" }\n  B@{ img: "https://second-very-long-host-name-for-wrapping.images.remote.example/b.png" }\n  A --> B`,
};

export const DIAGRAM_CASES: Record<string, string> = {
  ...REMOTE_DIAGRAMS,
  plain: 'flowchart TD\n  A[Start] --> B[End]',
  plainAgain: 'flowchart LR\n  C[Again] --> D[Done]',
  /** Text that must never reach a document the frame navigated to. */
  secret: 'flowchart TD\n  Secret[conversation text SECRET-123] --> B',
  /** Drawn: the label sanitizer drops the `<img>`, and the frame would refuse it anyway. */
  labelImage: `flowchart TD\n  A["<img src='${R}/label.png'> hi"] --> B`,
  /** Drawn: no-break spaces before punctuation, as French writes them, and one starting a line. */
  frenchLabel:
    'sequenceDiagram\n  participant A as Client\u00a0: d\u00e9but\n  A->>A: Bonjour\u00a0!\n\u00a0 Note over A: fin\u202f!',
  /** Drawn: ideographic spaces between words, as Japanese text writes them. */
  japaneseLabel:
    'flowchart TD\n  A[\u958b\u59cb\u3000\u51e6\u7406] --> B[\u7d42\u4e86\u3000\u78ba\u8a8d]',
  /** Drawn: a label mermaid typesets with KaTeX, and plain text beside it. */
  mathLabel: 'flowchart LR\n  A["$$x^2 + y^2 = z^2$$"] --> B[Pythagoras]',
};
