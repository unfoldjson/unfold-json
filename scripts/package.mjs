import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';

execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' });
const { version } = JSON.parse(await readFile('dist/manifest.json', 'utf8'));
await mkdir('release', { recursive: true });
const output = `release/unfold-json-${version}.zip`;
execFileSync('python3', ['-c', `
from pathlib import Path
from sys import argv
from zipfile import ZipFile, ZIP_DEFLATED

root = Path("dist")
with ZipFile(argv[1], "w", ZIP_DEFLATED) as archive:
    for path in sorted(root.rglob("*")):
        if path.is_file() and path.suffix != ".map":
            archive.write(path, path.relative_to(root).as_posix())
`, output], { stdio: 'inherit' });
console.log(`Packaged ${output}`);
