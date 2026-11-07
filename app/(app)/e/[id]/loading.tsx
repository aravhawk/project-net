/** Skeleton shaped like an entry: kind line, title, byline, action bar, body lines. */
export default function Loading() {
  const bar = "animate-pulse rounded-md bg-paper-3 motion-reduce:animate-none";
  return (
    <div role="status" aria-label="Loading entry" className="mx-auto w-full max-w-[44rem] pt-5 pb-28 md:pt-10">
      <div className="grid gap-4 px-4 sm:px-6">
        <div className={`${bar} h-4 w-40`} />
        <div className="grid gap-2.5">
          <div className={`${bar} h-9 w-11/12 md:h-12`} />
          <div className={`${bar} h-9 w-2/3 md:h-12`} />
        </div>
        <div className={`${bar} h-5 w-4/5`} />
        <div className="flex items-center gap-3 pt-1">
          <div className={`${bar} size-8`} />
          <div className="grid gap-1.5">
            <div className={`${bar} h-3.5 w-44`} />
            <div className={`${bar} h-3 w-28`} />
          </div>
        </div>
      </div>
      <div className="mt-7 flex gap-2 border-y border-rule px-4 py-3 sm:px-6">
        <div className={`${bar} h-9 w-28`} />
        <div className={`${bar} h-9 w-24`} />
      </div>
      <div className="mt-7 grid gap-3 px-4 sm:px-6">
        <div className={`${bar} aspect-[16/9] w-full`} />
        {[100, 96, 92, 98, 60].map((w, i) => (
          <div key={i} className={`${bar} h-4`} style={{ width: `${w}%` }} />
        ))}
      </div>
    </div>
  );
}
