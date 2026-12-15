'use strict';

/**
 * 동기화에 쓰는 순수 함수 모음. 저장소나 네트워크에 접근하지 않는다.
 *
 * 원격 노트 문서(RemoteNoteDoc): 로컬 오답과 같은 구조에서
 *   question.image = { name, type, hash } | null   (이미지 본문은 images/{id}/parts에 따로 있다)
 *   changedAt      = 이 변경이 처음 생긴 기기의 시각(ISO). 충돌 판정에 쓴다.
 *   deleted        = 삭제 표시
 * 올릴 이미지(ImageUpload): { meta: { name, type, size, hash, partCount }, parts: Uint8Array[] }
 */
const SyncCore = (() => {
  // Firestore 문서 한도 1 MiB 안에 여유를 둔 조각 크기.
  const PART_SIZE = 900000;

  const isSample = (id) => String(id).startsWith('sample-');

  async function sha256Hex(blob) {
    const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function splitBytes(bytes, size = PART_SIZE) {
    const parts = [];
    for (let offset = 0; offset < bytes.length; offset += size) {
      parts.push(bytes.slice(offset, offset + size));
    }
    return parts;
  }

  async function makeImageUpload(image, hash) {
    const parts = splitBytes(new Uint8Array(await image.blob.arrayBuffer()));
    return {
      meta: { name: image.name, type: image.type, size: image.blob.size, hash, partCount: parts.length },
      parts,
    };
  }

  /** 같은 버전의 조각이 모두 모였고 해시가 맞을 때만 원본 Blob을 돌려준다. */
  async function joinImage(meta, parts) {
    if (!meta || !Array.isArray(parts) || parts.length !== meta.partCount) return null;
    if (parts.some((part) => !part || part.hash !== meta.hash)) return null;
    const blob = new Blob(parts.map((part) => part.data), { type: meta.type });
    return (await sha256Hex(blob)) === meta.hash ? blob : null;
  }

  /** 같은 오답에 아직 올리지 못한 로컬 변경이 있을 때, 더 나중에 바뀐 쪽이 이긴다. 같으면 원격. */
  function decideIncoming(remoteDoc, pending) {
    if (!pending || remoteDoc.changedAt >= pending.changedAt) return 'apply';
    return 'keepLocal';
  }

  function toRemoteNote(note, changedAt, imageHash) {
    const { image } = note.question;
    return {
      ...note,
      question: {
        ...note.question,
        image: image && imageHash ? { name: image.name, type: image.type, hash: imageHash } : null,
      },
      changedAt,
      deleted: false,
    };
  }

  function tombstone(id, changedAt) {
    return { id, deleted: true, changedAt };
  }

  /**
   * 원격 문서를 로컬 오답으로 바꾼다.
   * 이미지는 마지막으로 맞춘 해시(syncedHash)와 같고 로컬에 본문이 있으면 그대로 두고,
   * 아니면 본문 없이(blob: null) 받는 중으로 표시한다.
   */
  function fromRemoteNote(doc, local, syncedHash) {
    const { changedAt, deleted, serverAt, ...note } = doc;
    const remoteImage = note.question && note.question.image;
    let image = null;
    if (remoteImage) {
      const localImage = local && local.question && local.question.image;
      image = localImage && localImage.blob && syncedHash === remoteImage.hash
        ? { ...localImage, hash: remoteImage.hash }
        : { name: remoteImage.name, type: remoteImage.type, hash: remoteImage.hash, blob: null };
    }
    return { ...note, question: { ...note.question, image } };
  }

  return {
    PART_SIZE,
    isSample,
    sha256Hex,
    splitBytes,
    makeImageUpload,
    joinImage,
    decideIncoming,
    toRemoteNote,
    tombstone,
    fromRemoteNote,
  };
})();
