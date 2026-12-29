/**
 * From the documents chosen in the plan to the paths
 * `speckeeper document` takes. Pure and browser-safe: the workspace uses it too.
 *
 * The command plans from paths, not from documents, so the paths are chosen
 * to give back exactly the documents ticked: a folder when everything
 * surveyed in it was ticked, else the files themselves. Everything ticked is
 * no path at all, which is the whole project.
 */
export interface PlannedFiles {
  readonly key: string;
  readonly files: readonly string[];
}

export function pathsFor(documents: readonly PlannedFiles[], selected: ReadonlySet<string>): string[] {
  const all = documents.flatMap((d) => d.files);
  const chosen = new Set(documents.filter((d) => selected.has(d.key)).flatMap((d) => d.files));
  if (chosen.size === all.length) return [];
  // Per folder: how many surveyed files are below it, and how many of those were chosen.
  const total = new Map<string, number>();
  const picked = new Map<string, number>();
  const folders = (file: string): string[] => {
    const parts = file.split("/").slice(0, -1);
    return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  };
  for (const file of all) for (const folder of folders(file)) total.set(folder, (total.get(folder) ?? 0) + 1);
  for (const file of chosen) for (const folder of folders(file)) picked.set(folder, (picked.get(folder) ?? 0) + 1);
  const paths = new Set<string>();
  for (const file of chosen) {
    // The outermost folder that holds nothing but chosen files stands for all of them.
    paths.add(folders(file).find((folder) => total.get(folder) === picked.get(folder)) ?? file);
  }
  return [...paths].sort();
}
