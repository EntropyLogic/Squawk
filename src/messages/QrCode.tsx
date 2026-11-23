/** A QR code as an SVG: dark modules on white with a quiet zone, so phones scan it in either theme. */
import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

export function QrCode({ text, size = 220, label }: { text: string; size?: number; label: string }) {
  const { n, path } = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text, 'Byte');
    q.make();
    const count = q.getModuleCount();
    let d = '';
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { n: count + 8, path: d };
  }, [text]);
  return <svg className="qr" width={size} height={size} viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges">
    <rect width={n} height={n} fill="#fff" />
    <path d={path} fill="#0B1F2A" />
  </svg>;
}
