export function SitePageIntro({
  kicker,
  title,
  lede,
}: {
  kicker: string;
  title: string;
  lede: string;
}) {
  return (
    <section className="border-b border-border">
      <div className="mx-auto max-w-[1180px] px-5 pb-8 pt-14 lg:pb-10 lg:pt-16">
        <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-primary">{kicker}</p>
        <h1 className="mt-3 max-w-3xl font-serif text-3xl leading-tight tracking-[-0.015em] sm:text-4xl">
          {title}
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground sm:text-base">
          {lede}
        </p>
      </div>
    </section>
  );
}
