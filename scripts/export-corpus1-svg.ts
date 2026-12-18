import fs from "node:fs";
import path from "node:path";
import { corpus1FloorPlans } from "../src/corpus1Plans";

const outDir = path.resolve("public/geometry/corpus-1");
fs.mkdirSync(outDir, { recursive: true });

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const wrap = (text: string, limit: number) => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && `${line} ${word}`.length > limit) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
};

for (const plan of Object.values(corpus1FloorPlans)) {
  const corridor = plan.corridor ?? { x: 72, y: 314, w: 1456, h: 110 };
  const rooms = plan.rooms
    .map((room) => {
      const shape =
        room.d ??
        `M${room.x} ${room.y}H${room.x + room.w}V${room.y + room.h}H${room.x}Z`;
      const lines = wrap(room.name, Math.max(9, Math.floor((room.w - 24) / 7)));
      const label = lines
        .map(
          (line, i) =>
            `<tspan x="${room.x + 14}" dy="${i ? 12 : 0}">${escape(line)}</tspan>`,
        )
        .join("");
      const doorSide =
        room.doorSide ?? (room.side === "north" ? "south" : "north");
      const doorPath =
        doorSide === "west" || doorSide === "east"
          ? (() => {
              const x = doorSide === "west" ? room.x : room.x + room.w,
                y = room.y + room.h * (room.door ?? 0.5),
                dir = doorSide === "west" ? 1 : -1;
              return `M${x} ${y - 13}v26 M${x} ${y - 13}h${dir * 13}v26`;
            })()
          : (() => {
              const x = room.x + room.w * (room.door ?? 0.5),
                y = doorSide === "south" ? room.y + room.h : room.y,
                dir = doorSide === "south" ? 1 : -1;
              return `M${x - 13} ${y}h26 M${x - 13} ${y}v${dir * 13}h13`;
            })();
      const displayNumber = room.displayNumber?.trim() || String(room.number);
      return `<g id="${room.key}" class="svg-room" data-room-key="${room.key}" data-room-number="${room.number}" data-display-number="${escape(displayNumber)}" data-room-name="${escape(room.name)}" role="button" tabindex="0" aria-label="Помещение ${escape(displayNumber)}, ${escape(room.name)}"><path d="${shape}" class="room-wall"/><text x="${room.x + Math.min(room.w / 2, 20)}" y="${room.y + Math.min(42, room.h * 0.26)}" text-anchor="${room.w < 90 ? "middle" : "start"}" class="room-number">${escape(displayNumber)}</text><text x="${room.x + 14}" y="${room.y + Math.min(65, room.h * 0.38)}" class="room-name"><title>${escape(room.name)}</title>${label}</text><path d="${doorPath}" class="door-mark"/></g>`;
    })
    .join("\n");
  const cores = plan.cores
    .map(
      (core, i) =>
        `<g class="stair-core" aria-label="Лестница ${i + 1}"><rect x="${core.x}" y="${core.y}" width="${core.w}" height="${core.h}"/><path d="M${core.x + 7} ${core.y + 8}H${core.x + core.w - 7}V${core.y + core.h * 0.48}H${core.x + 7}Z" class="stair-run"/>${Array.from({ length: 8 }, (_, n) => `<line x1="${core.x + 9}" x2="${core.x + core.w - 9}" y1="${core.y + 15 + n * 10}" y2="${core.y + 15 + n * 10}"/>`).join("")}<text x="${core.x + core.w / 2}" y="${core.y + core.h - 8}" text-anchor="middle">ЛЕСТНИЦА</text></g>`,
    )
    .join("\n");
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${plan.width} ${plan.height}" role="img" aria-labelledby="title desc">
  <title id="title">Корпус 1 — ${plan.title}</title>
  <desc id="desc">Векторная схема помещений, перерисованная по фотографии плана этажа.</desc>
  <style>
    .plate{fill:#fff;stroke:#59675d;stroke-width:7}.corridor{fill:#eef1ed;stroke:#9aa59b;stroke-width:2}.wall{stroke:#d9dfd9;stroke-width:1;stroke-dasharray:5 5}.room-wall{fill:#fff;stroke:#59675d;stroke-width:2.4;stroke-linejoin:round}.svg-room:hover .room-wall,.svg-room:focus .room-wall{fill:#edf5ef;stroke:#287a60;stroke-width:3}.room-number{font:700 22px Inter,'Segoe UI',Arial,sans-serif;fill:#202922}.room-name{font:500 10px Inter,'Segoe UI',Arial,sans-serif;fill:#536158}.door-mark{fill:none;stroke:#7c897f;stroke-width:1.3}.stair-core rect{fill:#f4f6f3;stroke:#66736a;stroke-width:2}.stair-run{fill:#fff;stroke:#aab3ab;stroke-width:1}.stair-core line{stroke:#929d94;stroke-width:1}.stair-core text{font:8px Inter,'Segoe UI',Arial,sans-serif;fill:#6c786f;letter-spacing:.5px}.corridor-label{font:600 10px Inter,'Segoe UI',Arial,sans-serif;fill:#758178;letter-spacing:1.5px}.stamp{font:600 9px Inter,'Segoe UI',Arial,sans-serif;fill:#778178;letter-spacing:.5px}
  </style>
  <rect x="0" y="0" width="${plan.width}" height="${plan.height}" fill="#f5f7f5"/>
  <rect x="62" y="92" width="1476" height="558" class="plate"/>
  <rect x="${corridor.x}" y="${corridor.y}" width="${corridor.w}" height="${corridor.h}" class="corridor"/>
  <path d="M${corridor.x + 2} ${corridor.y + 18}H${corridor.x + corridor.w - 2}M${corridor.x + 2} ${corridor.y + corridor.h - 17}H${corridor.x + corridor.w - 2}" class="wall"/>
  <text x="${corridor.x + corridor.w / 2}" y="${corridor.y + corridor.h / 2 + 4}" text-anchor="middle" class="corridor-label">КОРИДОР</text>
  ${rooms}
  ${cores}
  <text x="82" y="686" class="stamp">УЧЕБНЫЙ КОРПУС №1</text>
</svg>`;
  fs.writeFileSync(path.join(outDir, `floor-${plan.floor}.svg`), svg, "utf8");
}
