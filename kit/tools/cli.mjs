// Shared command-line reading for the kit's tools. Flags stay what each
// tool's usage line says: --flag value, with a bare word as the film.
export function cli(argv = process.argv.slice(2)) {
  const args = [...argv];
  const has = (name) => args.includes(name);
  const flag = (name, fallback) => (has(name) ? args[args.indexOf(name) + 1] : fallback);
  // The first bare word, skipping the value of a `valued` flag. `accept`
  // narrows it (an existing folder, a folder with index.html, ...).
  const positional = ({ accept = (arg) => !arg.startsWith("--"), valued = [] } = {}) => {
    for (let i = 0; i < args.length; i++) {
      if (args[i].startsWith("--")) {
        if (valued.includes(args[i])) i++;
        continue;
      }
      if (accept(args[i], i)) return args[i];
    }
    return undefined;
  };
  return { args, has, flag, positional };
}
