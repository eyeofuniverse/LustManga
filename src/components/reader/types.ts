export interface ReaderPage {
  n: number;
  src: string;
  /** addresses to try, in order, when `src` fails to load (our own stored copy when `src` is the source site's) */
  alt?: string[];
  w: number;
  h: number;
}
