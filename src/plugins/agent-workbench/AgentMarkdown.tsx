import {memo, useId, useMemo} from "react";
import Markdown, {type Components} from "react-markdown";
import remarkGfm from "remark-gfm";

// Keep footnotes local to one reply. Model-generated links cannot navigate the desktop webview.
function replyComponents(prefix: string): Components {
  return {
    table: ({children}) => <div className="agent-markdown-table" role="region" aria-label="表格" tabIndex={0}>
      <table>{children}</table>
    </div>,
    h2: ({id, children}) => <h2 id={id === "footnote-label" ? prefix + id : id}>{children}</h2>,
    a({node, href, children, ...props}) {
      const reference = node?.properties.dataFootnoteRef;
      if ((!reference && node?.properties.dataFootnoteBackref === undefined) || !href?.startsWith("#" + prefix)) {
        return <>{children}</>;
      }
      return <a {...props} href={href} aria-describedby={reference ? prefix + "footnote-label" : undefined}
        onClick={event => {
          event.preventDefault();
          document.getElementById(href.slice(1))?.scrollIntoView({block: "nearest"});
        }}>{children}</a>;
    },
  };
}

// Streaming updates to the latest reply should not parse the entire transcript again.
export const AgentMarkdown = memo(function AgentMarkdown({text}: {text: string}) {
  const prefix = "reply-" + useId().replace(/[^a-zA-Z0-9_-]/g, "") + "-";
  const components = useMemo(() => replyComponents(prefix), [prefix]);
  return <div className="agent-markdown">
    <Markdown remarkPlugins={[remarkGfm]} components={components} skipHtml disallowedElements={["img"]}
      remarkRehypeOptions={{clobberPrefix: prefix, footnoteLabel: "脚注", footnoteBackLabel: "返回正文"}}>
      {text}
    </Markdown>
  </div>;
});
