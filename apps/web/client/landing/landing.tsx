import { useLayoutEffect, useRef } from "react";
import { ArrowDown } from "lucide-react";
import { NotebookBrand } from "../notebook-brand.tsx";
import pinePrint from "./assets/black-pine.webp";
import "./landing.css";

function BonsaiCover() {
  const stage = useRef<HTMLDivElement>(null);
  const home = useRef<HTMLAnchorElement>(null);
  const opening = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const cover = stage.current!;
    const wordmark = home.current!;
    const marker = opening.current!;
    function align() {
      const x = (cover.clientWidth - wordmark.offsetWidth) / 2;
      const y = (cover.clientHeight - wordmark.offsetHeight) / 2;
      const radius = (wordmark.offsetWidth - marker.offsetLeft) / 2;
      cover.style.setProperty("--start-x", x + "px");
      cover.style.setProperty("--start-y", y + "px");
      cover.style.setProperty("--iris-x", x + marker.offsetLeft + radius + "px");
      cover.style.setProperty("--iris-y", y + marker.offsetTop + marker.offsetHeight / 2 + "px");
      cover.style.setProperty("--iris-rx", radius * .73 + "px");
      cover.style.setProperty("--iris-ry", marker.offsetHeight * .49 + "px");
      cover.style.setProperty("--dock-scale", String((cover.clientWidth < 600 ? 104 : 126) / wordmark.offsetWidth));
    }
    align();
    const observer = new ResizeObserver(align);
    for (const element of [cover, wordmark, marker]) observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <section className="bonsai-stage" ref={stage} aria-label="twodo">
      <div className="bonsai-reveal" aria-hidden="true">
        <img src={pinePrint} width="1248" height="832" alt="" fetchPriority="high" />
      </div>
      <header className="cover-header">
        <h1>
          <a ref={home} className="cover-home" href="/" aria-label="twodo home">
            <NotebookBrand>twod<span className="wordmark-opening" ref={opening} />o</NotebookBrand>
          </a>
        </h1>
        <nav aria-label="Account" className="cover-account">
          <a href="/app">Sign in</a>
          <a href="/auth/signup" className="cover-signup">Sign up</a>
        </nav>
      </header>
      <div className="cover-intro">
        <p>A weekly notebook for your tasks, notes, and calendar.</p>
        <a href="#features">Explore features <ArrowDown size={14} aria-hidden="true" /></a>
      </div>
    </section>
  );
}

export default function Landing() {
  return (
    <main className="field-guide">
      <a className="field-skip" href="#features">Skip to features</a>
      <BonsaiCover />
      <section className="field-features" id="features" aria-labelledby="feature-title">
        <div className="feature-width">
          <h2 id="feature-title">Features</h2>
          <dl className="feature-list">
            <div>
              <dt>Vim shortcuts</dt>
              <dd>Move between tasks with <kbd>j</kbd> and <kbd>k</kbd>. Press <kbd>x</kbd> to check one off.</dd>
            </div>
            <div>
              <dt>Planner plugins</dt>
              <dd>Enable the tools you use for fitness, nutrition, budgeting, or focused work.</dd>
            </div>
            <div>
              <dt>Gmail + Google Health</dt>
              <dd>Review task suggestions from Gmail. Import recorded workouts from Google Health.</dd>
            </div>
          </dl>
          <footer className="field-footer"><a href="/">twodo</a><a href="/privacy/">Privacy</a></footer>
        </div>
      </section>
    </main>
  );
}
