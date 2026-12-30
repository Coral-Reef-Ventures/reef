import classes from "./Prose.module.css";

/**
 * HTML rendered at build from the site's own Markset, styled with the site's type. The HTML comes from
 * @markset-lang/render-html, which never passes raw HTML through from the source, so it is safe to set as it is.
 */
export const Prose = ({ html }: { html: string }) => (
  // biome-ignore lint/security/noDangerouslySetInnerHtml lint/style/useNamingConvention: the build's own rendered Markset; React names the key __html.
  <article className={classes.prose} dangerouslySetInnerHTML={{ __html: html }} />
);
