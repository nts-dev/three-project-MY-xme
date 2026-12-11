// Colour-grades a folder of map tiles into a new folder (the source is not changed): every tile
// out = a * in + b per channel, from a grade file { r: [a, b], g: [a, b], b: [a, b] }. Used for
// the plain downloaded satellite tiles, so they match the edited ones (bake-edited-tiles.mjs
// applies the same terrain/<project>/imagery-grade.json to what it writes).
//
// cd scripts/imagery && npm install
// node grade-tiles.mjs <source folder> <out folder> <grade json>
// e.g. node grade-tiles.mjs E:/three-project-ws/files/terrain/153_L2/imagery
//          E:/three-project-ws/files/terrain/153_L2/imagery-graded
//          E:/three-project-ws/files/terrain/153_L2/imagery-grade.json
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const [source, out, gradeFile] = process.argv.slice(2);
if (!source || !out || !gradeFile) {
    console.error("usage: node grade-tiles.mjs <source folder> <out folder> <grade json>");
    process.exit(1);
}
if (path.resolve(source) === path.resolve(out)) throw new Error("the out folder must differ from the source");
const grade = JSON.parse(await fs.readFile(gradeFile, "utf8"));
const index = JSON.parse(await fs.readFile(path.join(source, "index.json"), "utf8"));
const work = `${out}-new`;
await fs.rm(work, { recursive: true, force: true });

const files = [];
const walk = async (dir) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (/\.(jpe?g|png)$/i.test(entry.name)) files.push(full);
    }
};
await walk(source);

let done = 0;
const worker = async () => {
    while (files.length) {
        const file = files.pop();
        const target = path.join(work, path.relative(source, file));
        await fs.mkdir(path.dirname(target), { recursive: true });
        await sharp(file)
            .linear([grade.r[0], grade.g[0], grade.b[0]], [grade.r[1], grade.g[1], grade.b[1]])
            .jpeg({ quality: 90, mozjpeg: true })
            .toFile(target);
        if (++done % 500 === 0) console.log(`${done} tiles`);
    }
};
await Promise.all(Array.from({ length: 6 }, worker));
await fs.writeFile(path.join(work, "index.json"), JSON.stringify({ ...index, source: index.source || source, grade, note: `${index.note || ""} Colour-graded copy (scripts/imagery/grade-tiles.mjs).`.trim() }, null, 1));
await fs.rm(out, { recursive: true, force: true });
await fs.rename(work, out);
console.log(`done: ${done} graded tiles in ${out}`);
