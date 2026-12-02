// 폰 채팅 보기 — 내 말에 붙인 사진을 말풍선용으로 작게(긴 변 CHAT_PHOTO_EDGE · jpeg). 상한 · 싣는 순서는 src/lib/pane-chat.mts withChatPhotos
// nativeImage 는 png · jpeg 를 읽는다 — 못 읽는 모양(gif 등)은 null 이라 그 사진은 장 수로만 간다
import { nativeImage } from 'electron'
import { CHAT_PHOTO_QUALITY, fitPhoto } from '../lib/pane-chat.mts'
import type { PhotoThumb } from '../lib/pane-chat.mts'

export const chatThumb: PhotoThumb = (bytes) => {
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) return null
  const size = image.getSize()
  const fit = fitPhoto(size.width, size.height)
  const small = fit.width < size.width || fit.height < size.height ? image.resize({ ...fit, quality: 'good' }) : image
  return { ...fit, jpeg: small.toJPEG(CHAT_PHOTO_QUALITY) }
}
