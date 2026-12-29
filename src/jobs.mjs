// The jobs that make the apps agree with each other's intent (tracks.mjs, subtitles.mjs, downloads.mjs): each runs
// exactly while its feature is on (Settings → Features) and the app it works with is set up (Settings → Connections).

/**
 * `makers`: { <name>: { feature, isReady() (the app it needs is set up), make() → the job } }; `isOn(feature)`.
 * Returns { running ({ <name>: its job, while it runs }), start(), apply() (the settings changed), stop() }.
 */
export function featureJobs({ makers, isOn }) {
  const running = {};
  let isStarted = false;

  function apply() {
    for (const [name, { feature, isReady, make }] of Object.entries(makers)) {
      const isWanted = isStarted && isOn(feature) && isReady();
      if (isWanted && !running[name]) {
        running[name] = make();
        running[name].start();
      } else if (!isWanted && running[name]) {
        running[name].stop();
        delete running[name];
      }
    }
  }

  const set = (started) => {
    isStarted = started;
    apply();
  };
  return { running, apply, start: () => set(true), stop: () => set(false) };
}
