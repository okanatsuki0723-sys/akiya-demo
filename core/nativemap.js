export const NATIVE_OFF = { on: false, lat: 0, lon: 0, mpp: 1, heading: 0, x: 0, y: 0, w: 0, h: 0 };
/**
 * 端末の衛星写真を使うか。「衛星」を選んでいて、iPhone のアプリで、位置合わせの基準(proj)があり、
 * 地図を斜めにしていない(ナビの「進む向き」は CSS で傾けるので、下の地図と合わない)とき。
 * それ以外(パソコンのデモ・斜め・昔の写真・地図)は、今までどおり国土地理院の画像をキャンバスに描く。
 */
export function useNativeSat(base, nativeAvail, hasProj, tilted) {
    return base === 'aerial' && nativeAvail && hasProj && !tilted;
}
/** 画面の地図の状態 → ネイティブの地図の映し方 */
export function camFor(proj, center, scale, upBearing, rect) {
    if (!Number.isFinite(scale) || scale <= 0)
        throw new RangeError(`縮尺が不正です: ${scale}`);
    const ll = proj.toLL(center);
    const heading = ((upBearing % 360) + 360) % 360;
    return { on: true, lat: ll.lat, lon: ll.lon, mpp: 1 / scale, heading, x: rect.x, y: rect.y, w: rect.w, h: rect.h };
}
/**
 * 同じ映し方を何度も送らないための目印。位置は約1cm、縮尺は0.1%、向きは0.05度、枠は0.5ポイントで丸める
 * (それより小さい違いは画面で見えない)。
 */
export function camKey(c) {
    if (!c.on)
        return 'off';
    const r = (v, step) => Math.round(v / step);
    return [r(c.lat, 1e-7), r(c.lon, 1e-7), r(Math.log(c.mpp), 0.001), r(c.heading, 0.05), r(c.x, 0.5), r(c.y, 0.5), r(c.w, 0.5), r(c.h, 0.5)].join(',');
}
