import React, { memo, useMemo, useRef, useEffect } from 'react';
import { ImageOff } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import { useToastContext } from '@librechat/client';
import { PermissionTypes, Permissions, apiBaseUrl, request } from 'librechat-data-provider';
import type { ImageSource } from '~/utils';
import {
  handleDoubleClick,
  triggerDownload,
  resolveInlineMedia,
  toAbsoluteFilePath,
  classifyImageSource,
} from '~/utils';
import Mermaid, { MermaidErrorBoundary } from '~/components/Messages/Content/Mermaid';
import { useCodeBlockContext, useMediaContext } from '~/Providers';
import CodeBlock from '~/components/Messages/Content/CodeBlock';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useFileDownload } from '~/data-provider';
import { useLocalize } from '~/hooks';
import store from '~/store';

type TCodeProps = {
  inline?: boolean;
  className?: string;
  children: React.ReactNode;
};

const isSingleLineCode = (children: React.ReactNode): boolean => {
  if (typeof children === 'string') {
    return !children.includes('\n');
  }
  if (Array.isArray(children)) {
    return children.every((child) => typeof child === 'string' && !child.includes('\n'));
  }
  return false;
};

/**
 * A file the MindStone agent handed the user (MindStone-Agent #219): the gateway writes this exact
 * relative link. The Console authenticates with a bearer token a plain link can't carry, so the click
 * fetches the file with the signed-in session and saves it under its name.
 */
const MINDSTONE_FILE_LINK = /^\/api\/mindstone\/files\/([0-9a-f]{32})(?:\/([^/?#]{1,400}))?$/;

function mindstoneFileName(encoded: string | undefined): string {
  try {
    // A slash, backslash or control character (U+0000 to U+001F, U+007F) becomes "_".
    const name = Array.from(decodeURIComponent(encoded ?? ''), (c) =>
      c === '/' || c === '\\' || c < ' ' || c === '\u007f' ? '_' : c,
    ).join('');
    return name || 'file';
  } catch {
    return 'file';
  }
}

/** The download link for a file the MindStone agent stored: fetched with the session, saved under its name. */
function MindStoneFileLink({
  href,
  id,
  encodedName,
  children,
}: {
  href: string;
  id: string;
  encodedName?: string;
  children: React.ReactNode;
}) {
  const { showToast } = useToastContext();
  const localize = useLocalize();
  const handleDownload = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    try {
      const response = await request.getResponse(`/api/mindstone/files/${id}`, {
        responseType: 'blob',
        headers: { Accept: 'application/octet-stream' },
      });
      triggerDownload(
        window.URL.createObjectURL(response.data as Blob),
        mindstoneFileName(encodedName),
      );
    } catch (error) {
      console.error('Error downloading the MindStone file:', error);
      showToast({ status: 'error', message: localize('com_ui_download_error') });
    }
  };
  return (
    <a href={href} onClick={handleDownload} data-testid="mindstone-file-link">
      {children}
    </a>
  );
}

/**
 * Models often put a path in inline code. An inline code span that is exactly a MindStone file link
 * becomes the same download link (MindStone-Agent #219), still shown as code.
 */
function mindstoneFileInCode(
  children: React.ReactNode,
  className?: string,
): React.ReactElement | null {
  if (
    className ||
    (typeof children !== 'string' &&
      !(Array.isArray(children) && children.length === 1 && typeof children[0] === 'string'))
  ) {
    return null;
  }
  const text = (Array.isArray(children) ? children[0] : children).trim();
  const match = MINDSTONE_FILE_LINK.exec(text);
  if (!match) {
    return null;
  }
  return (
    <MindStoneFileLink href={text} id={match[1]} encodedName={match[2]}>
      <code>{text}</code>
    </MindStoneFileLink>
  );
}

export const code: React.ElementType = memo(function MarkdownCode({
  className,
  children,
}: TCodeProps) {
  const canRunCode = useHasAccess({
    permissionType: PermissionTypes.RUN_CODE,
    permission: Permissions.USE,
  });
  const match = /language-(\w+)/.exec(className ?? '');
  const lang = match && match[1];
  const isMath = lang === 'math';
  const isMermaid = lang === 'mermaid';
  const isSingleLine = isSingleLineCode(children);

  const { getNextIndex, getNextMermaidIndex, resetCounter } = useCodeBlockContext();
  const blockIndex = useRef(getNextIndex(isMath || isMermaid || isSingleLine)).current;
  /* Mermaid fences do not consume a code-block index, so every one of them in a
   * message would otherwise share `blockIndex` and collapse onto a single
   * artifact id. They carry their own sequence instead. */
  const mermaidIndex = useRef(isMermaid ? getNextMermaidIndex() : -1).current;

  useEffect(() => {
    resetCounter();
  }, [children, resetCounter]);

  if (isMath) {
    return <>{children}</>;
  } else if (isMermaid) {
    const content = typeof children === 'string' ? children : String(children);
    return (
      <MermaidErrorBoundary code={content}>
        <Mermaid id={`mermaid-${mermaidIndex}`}>{content}</Mermaid>
      </MermaidErrorBoundary>
    );
  } else if (isSingleLine) {
    return (
      mindstoneFileInCode(children, className) ?? (
        <code onDoubleClick={handleDoubleClick} className={className}>
          {children}
        </code>
      )
    );
  } else {
    return (
      <CodeBlock
        lang={lang ?? 'text'}
        codeChildren={children}
        blockIndex={blockIndex}
        allowExecution={canRunCode}
      />
    );
  }
});
code.displayName = 'MarkdownCode';

export const codeNoExecution: React.ElementType = memo(function MarkdownCodeNoExecution({
  className,
  children,
}: TCodeProps) {
  const match = /language-(\w+)/.exec(className ?? '');
  const lang = match && match[1];

  if (lang === 'math') {
    return children;
  } else if (lang === 'mermaid') {
    const content = typeof children === 'string' ? children : String(children);
    return <Mermaid>{content}</Mermaid>;
  } else if (isSingleLineCode(children)) {
    return (
      mindstoneFileInCode(children, className) ?? (
        <code onDoubleClick={handleDoubleClick} className={className}>
          {children}
        </code>
      )
    );
  } else {
    return <CodeBlock lang={lang ?? 'text'} codeChildren={children} allowExecution={false} />;
  }
});
codeNoExecution.displayName = 'MarkdownCodeNoExecution';

type TAnchorProps = {
  href: string;
  children: React.ReactNode;
};

export const a: React.ElementType = memo(function MarkdownAnchor({ href, children }: TAnchorProps) {
  const user = useRecoilValue(store.user);
  const { showToast } = useToastContext();
  const localize = useLocalize();

  const {
    file_id = '',
    filename = '',
    filepath,
  } = useMemo(() => {
    const pattern = new RegExp(`(?:files|outputs)/${user?.id}/([^\\s]+)`);
    const match = href.match(pattern);
    if (match && match[0]) {
      const path = match[0];
      const parts = path.split('/');
      const name = parts.pop();
      const file_id = parts.pop();
      return { file_id, filename: name, filepath: path };
    }
    return { file_id: '', filename: '', filepath: '' };
  }, [user?.id, href]);

  const { refetch: downloadFile } = useFileDownload(user?.id ?? '', file_id, { direct: false });
  const props: { target?: string; onClick?: React.MouseEventHandler } = { target: '_blank' };

  const mindstoneFile = MINDSTONE_FILE_LINK.exec(href ?? '');
  if (mindstoneFile) {
    return (
      <MindStoneFileLink href={href} id={mindstoneFile[1]} encodedName={mindstoneFile[2]}>
        {children}
      </MindStoneFileLink>
    );
  }

  if (!file_id || !filename) {
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  }

  const handleDownload = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    try {
      const stream = await downloadFile();
      if (stream.data == null || stream.data === '') {
        console.error('Error downloading file: No data found');
        showToast({
          status: 'error',
          message: localize('com_ui_download_error'),
        });
        return;
      }
      triggerDownload(stream.data, filename);
    } catch (error) {
      console.error('Error downloading file:', error);
    }
  };

  props.onClick = handleDownload;
  props.target = '_blank';

  const domainServerBaseUrl = `${apiBaseUrl()}/api`;

  return (
    <a
      href={
        filepath?.startsWith('files/')
          ? `${domainServerBaseUrl}/${filepath}`
          : `${domainServerBaseUrl}/files/${filepath}`
      }
      {...props}
    >
      {children}
    </a>
  );
});
a.displayName = 'MarkdownAnchor';

type TParagraphProps = {
  children: React.ReactNode;
};

export const p: React.ElementType = memo(function MarkdownParagraph({ children }: TParagraphProps) {
  return <p className="mb-2 whitespace-pre-wrap">{children}</p>;
});
p.displayName = 'MarkdownParagraph';

type TTableProps = {
  children: React.ReactNode;
};

export const table: React.ElementType = memo(function MarkdownTable({ children }: TTableProps) {
  return (
    <div className="markdown-table-wrapper w-full max-w-full">
      <table>{children}</table>
    </div>
  );
});
table.displayName = 'MarkdownTable';

type TImageProps = {
  src?: string;
  alt?: string;
  title?: string;
  className?: string;
  style?: React.CSSProperties;
};

/**
 * Stands in for an image the reply points at but this install doesn't serve. It shows the alt
 * text and only the destination host; the link opens the image in a new tab, without a referrer
 * or an opener, so nothing is requested from that host until the user clicks.
 */
function ImagePlaceholder({
  alt,
  source,
}: {
  alt?: string;
  source: Exclude<ImageSource, { kind: 'install' }>;
}) {
  const localize = useLocalize();
  return (
    <span
      role="group"
      aria-label={localize('com_ui_image_not_loaded')}
      data-testid="markdown-image-placeholder"
      className="my-1 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border-light bg-surface-secondary px-3 py-2 align-middle text-sm text-text-secondary"
    >
      <ImageOff className="size-4 shrink-0" aria-hidden="true" />
      {alt ? <span className="break-words text-text-primary">{alt}</span> : null}
      {source.kind === 'remote' ? (
        <a
          href={source.href}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          data-testid="markdown-image-open"
          className="rounded-sm underline underline-offset-2 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-heavy"
        >
          {localize('com_ui_image_open_remote', { 0: source.host })}
        </a>
      ) : (
        <span>{localize('com_ui_image_unavailable')}</span>
      )}
    </span>
  );
}

const INSTALL_SOURCE: ImageSource = { kind: 'install' };

export const img: React.ElementType = memo(function MarkdownImage({
  src,
  alt,
  title,
  className,
  style,
}: TImageProps) {
  const baseURL = apiBaseUrl();
  /** A model writing `![DTI](5_dti.png)` is naming a file its run produced,
   *  not a path the browser can fetch. Resolving the reference against the
   *  turn's attachments is what turns those into the chart instead of a
   *  broken-image glyph; an unmatched source keeps its original behavior. */
  const { attachmentsByName } = useMediaContext();

  const { fixedSrc, source } = useMemo(() => {
    const attachment = resolveInlineMedia(src, attachmentsByName);
    const resolved = toAbsoluteFilePath(attachment?.filepath ?? src ?? '', baseURL);
    return {
      fixedSrc: resolved,
      source:
        attachment != null && resolved ? INSTALL_SOURCE : classifyImageSource(resolved, baseURL),
    };
  }, [src, baseURL, attachmentsByName]);

  if (source.kind !== 'install') {
    return <ImagePlaceholder alt={alt} source={source} />;
  }
  return <img src={fixedSrc} alt={alt} title={title} className={className} style={style} />;
});
img.displayName = 'MarkdownImage';
