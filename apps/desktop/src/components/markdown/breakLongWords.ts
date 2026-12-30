type Node = { type: string; tagName?: string; value?: string; properties?: object; children?: Node[] };

/**
 * Rehype plugin for tables. A column is never narrower than its longest unbreakable word, so one long word widens the
 * table by thousands of pixels. Words of 16 characters or more get a span that may break anywhere (markdown.css);
 * shorter words stay whole.
 */
export default function breakLongWords() {
  const visit = (node: Node, inTable: boolean) => {
    node.children = node.children?.flatMap(child => {
      if (child.type !== "text" || !inTable) {
        visit(child, inTable || child.tagName === "table");
        return [child];
      }
      return child.value!.split(/(\S{16,})/u).map((value, i): Node => {
        const text = { type: "text", value };
        return i % 2 ? { type: "element", tagName: "span", properties: { className: ["long-word"] }, children: [text] } : text;
      });
    });
  };
  return (tree: Node) => visit(tree, false);
}
