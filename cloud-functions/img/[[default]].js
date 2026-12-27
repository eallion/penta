import { handleImageRequest } from '../../lib/images.js';

export function onRequest(context) {
  return handleImageRequest(context.request, context.env || {});
}
