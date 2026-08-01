import { writeFile } from "node:fs/promises";
import { buildBlackWhitePdf } from "../app/receipt-scanner.ts";

const output = process.argv[2];
if (!output) throw new Error("Ausgabepfad fehlt.");
const page = (width, height, titleOffset) => {
  const pixels = new Uint8Array(width * height).fill(255);
  const line = (left, top, right, bottom) => {
    for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) pixels[y * width + x] = 0;
  };
  line(60, 70 + titleOffset, width - 60, 82 + titleOffset);
  for (let y = 150; y < height - 120; y += 58) line(70, y, width - 130 - (y % 90), y + 7);
  line(width - 230, height - 100, width - 60, height - 84);
  return { pixels, width, height };
};
const pdf = await buildBlackWhitePdf([page(640, 920, 0), page(720, 1020, 18)]);
await writeFile(output, new Uint8Array(await pdf.arrayBuffer()));
console.log(output);
