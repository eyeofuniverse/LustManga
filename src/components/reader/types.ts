export interface ReaderPage {
  n: number;
  src: string;
  /** addresses to try, in order, when `src` fails to load (our own stored copy when `src` is the source site's) */
  alt?: string[];
  /** where "Download this chapter" gets the page from; null when it cannot be downloaded; undefined = use `src` */
  dl?: string | null;
  w: number;
  h: number;
}
