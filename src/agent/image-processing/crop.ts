// Cropping out of a rendered page: a box (a figure, table or passage of a library page, with
// its caption) or a full-width band (the older, simpler case). One code path for both.
import type * as Photon from "@silvia-odwyer/photon-node";
import { loadPhoton } from "./photon.mjs";

/** A box of a picture as fractions of its width and height (0 = left or top edge, 1 = right or bottom edge). */
export interface CropFractions {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

/**
 * The box of `bytes` (a PNG or JPEG) between the four fractions, as PNG. Null when Photon is
 * unavailable, the bytes cannot be decoded, or the box is too small to be a picture.
 */
export async function cropBox(bytes: Uint8Array, box: CropFractions): Promise<Uint8Array | null> {
	const { left, top, right, bottom } = box;
	if (!(left >= 0 && top >= 0 && right <= 1 && bottom <= 1 && right > left && bottom > top)) return null;
	const photon = (await loadPhoton()) as typeof Photon | null;
	if (!photon) return null;
	let image: Photon.PhotonImage | null = null;
	let part: Photon.PhotonImage | null = null;
	try {
		image = photon.PhotonImage.new_from_byteslice(bytes);
		const width = image.get_width();
		const height = image.get_height();
		const x1 = Math.max(0, Math.floor(left * width));
		const x2 = Math.min(width, Math.ceil(right * width));
		const y1 = Math.max(0, Math.floor(top * height));
		const y2 = Math.min(height, Math.ceil(bottom * height));
		if (y2 - y1 < 16 || x2 - x1 < 16) return null;
		part = photon.crop(image, x1, y1, x2, y2);
		return part.get_bytes();
	} catch {
		return null;
	} finally {
		part?.free();
		image?.free();
	}
}

/**
 * The band of `bytes` between `top` and `bottom`, each a fraction of the picture's height,
 * full width, as PNG. Null when it cannot be cut or the band is too thin to be a picture.
 */
export async function cropVerticalBand(bytes: Uint8Array, top: number, bottom: number): Promise<Uint8Array | null> {
	return cropBox(bytes, { left: 0, top, right: 1, bottom });
}
