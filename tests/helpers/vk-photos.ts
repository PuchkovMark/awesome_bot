export const testPhotoBytes = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgEPgPAAEjARCBIwX4AAAAAElFTkSuQmCC',
] as const;

export function photoAttachment(
  id: number,
  url = `https://sun9.userapi.com/${id}.png?key=private-photo-key`,
) {
  return {
    type: 'photo',
    photo: {
      id,
      owner_id: 42,
      access_key: 'private-access-key',
      sizes: [{ width: 1, height: 1, url }],
    },
  };
}

export function photoResponse(index = 0) {
  return new Response(Buffer.from(testPhotoBytes[index]!, 'base64'), {
    headers: { 'content-type': 'image/png' },
  });
}
