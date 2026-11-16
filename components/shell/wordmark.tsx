import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * "Pn" in Newsreader italic, weight 500, optical size 15, with tracking-tight applied, as outlines in font units (2000
 * per em, baseline at 1470). Drawn instead of typed so the italic font file (about 147 KB) is not needed on every page:
 * the stamp is the only italic Newsreader most pages show. It scales with the stamp's font size (1em tall).
 */
const MARK_PATH =
  "M760.4 -685.6Q846.7 -685.6 914.4 -710.1Q982.1 -734.7 1028.8 -780.5Q1075.4 -826.4 1100.1 -891.4Q1124.7 -956.4 1124.7 -1037.3Q1124.7 -1104 1097.7 -1150.5Q1070.6 -1197 1011.3 -1221.3Q951.9 -1245.6 856.1 -1245.6H541.9L582.7 -1358.5H908.8Q1063.5 -1358.5 1158.3 -1318.9Q1253.2 -1279.4 1296.7 -1210.5Q1340.2 -1141.5 1340.2 -1052.3Q1340.2 -947.7 1301.2 -859.8Q1262.2 -772 1186.1 -707.8Q1110 -643.6 998.2 -608.1Q886.5 -572.7 740.9 -572.7H340.4L372.5 -685.6ZM353.8 -101.6 498.4 -54.8 481.7 0H-42.2L-25.2 -54.8L141 -104.5L492 -1256.9L347.1 -1303.7L364.1 -1358.5H736.5ZM1273 -604.8 1238.2 -618.6Q1277.3 -735.8 1329.3 -801.3Q1381.3 -866.8 1445.4 -893.4Q1509.5 -920.1 1582.2 -920.1Q1605.2 -920.1 1625.8 -918.1Q1646.4 -916.2 1667.2 -913Q1688 -909.8 1710.6 -904.4L1569.9 -445.4L1574.5 -449.2Q1631.8 -562 1691 -649.6Q1750.3 -737.2 1812 -797.1Q1873.7 -857 1938.1 -888.1Q2002.6 -919.2 2069.7 -919.2Q2164.4 -919.2 2203.9 -877.1Q2243.4 -835.1 2243.4 -769.4Q2243.4 -734.1 2232.4 -688.5Q2221.4 -642.9 2197.6 -582.8L1997.7 -75.1L1980.3 -129.5Q2021 -128.7 2065.9 -142Q2110.9 -155.3 2160.5 -183.2Q2210.2 -211 2263.2 -252.4L2299.9 -207.5Q2217.9 -121.1 2147.1 -70.6Q2076.3 -20.2 2015.3 0.9Q1954.3 22 1899.3 22Q1828.1 22 1808 -2.8Q1787.9 -27.7 1813.6 -91.9L2018 -608.1Q2031.7 -642.9 2038.2 -666.5Q2044.7 -690.2 2044.7 -708.2Q2044.7 -733.9 2027.8 -749.3Q2011 -764.7 1970.4 -764.7Q1919.4 -764.7 1860.4 -725.1Q1801.4 -685.4 1742.4 -613.1Q1683.5 -540.8 1631.8 -441.9Q1580.2 -343 1543.4 -224.6L1473.8 0H1282L1513.8 -765.6Q1510.5 -765.6 1507.1 -765.6Q1503.7 -765.6 1500 -765.6Q1456.2 -765.6 1418.6 -752.3Q1381.1 -738.9 1345.8 -704.1Q1310.5 -669.4 1273 -604.8Z";

/** Typographic mark: a square stamp with the network's initials. */
export function Mark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-grid size-8 shrink-0 place-items-center rounded-md border border-ink bg-paper text-[15px] leading-none text-ink",
        className,
      )}
    >
      <svg viewBox="0 -1470 2292 2000" width="1.146em" height="1em" fill="currentColor" className="block">
        <path d={MARK_PATH} />
      </svg>
    </span>
  );
}

export function Wordmark({ href = "/home", compact = false, className }: { href?: string; compact?: boolean; className?: string }) {
  return (
    <Link href={href} className={cn("inline-flex min-h-10 items-center gap-2.5 text-ink", className)} aria-label="The Project Network, home">
      <Mark />
      {compact ? null : (
        <span className="type-display text-[1.1rem] leading-none whitespace-nowrap">The Project Network</span>
      )}
    </Link>
  );
}
