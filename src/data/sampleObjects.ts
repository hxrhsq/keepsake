import type { KeepsakeObject, ObjectArchetype } from '../types/keepsake';

export const CUSTOM_OBJECT_FALLBACK_IMAGE = '/images/objects/custom-keepsake.jpg';

export const SAMPLE_OBJECTS: KeepsakeObject[] = [
  {
    id: 'old-camera',
    name: 'Old Camera',
    subtitle: '35mm film camera, worn brass & leather strap',
    archetype: 'camera',
    imageUrl: '/images/objects/old-camera.jpg',
    editorialCaption: 'Summers, road trips, and frames never developed.',
  },
  {
    id: 'leather-jacket',
    name: 'Leather Jacket',
    subtitle: 'Softened dark leather, creased at the elbows',
    archetype: 'jacket',
    imageUrl: '/images/objects/leather-jacket.jpg',
    editorialCaption: 'Late trains, cold evenings, and younger years.',
  },
  {
    id: 'vinyl-record',
    name: 'Vinyl Record',
    subtitle: '12-inch LP in a paper inner sleeve',
    archetype: 'vinyl',
    imageUrl: '/images/objects/vinyl-record.jpg',
    editorialCaption: 'Living rooms, borrowed turntables, and Track 3.',
  },
  {
    id: 'wristwatch',
    name: 'Wristwatch',
    subtitle: 'Mechanical dial with a worn leather band',
    archetype: 'watch',
    imageUrl: '/images/objects/wristwatch.jpg',
    editorialCaption: 'Quiet routines and hours passed from hand to hand.',
  },
  {
    id: 'coffee-mug',
    name: 'Coffee Mug',
    subtitle: 'Speckled stoneware, familiar weight',
    archetype: 'mug',
    imageUrl: '/images/objects/coffee-mug.jpg',
    editorialCaption: 'Early kitchens, half-awake thoughts, ordinary mornings.',
  },
  {
    id: 'postcard',
    name: 'Postcard',
    subtitle: 'Faded ink, postmarked across an ocean or border',
    archetype: 'postcard',
    imageUrl: '/images/objects/postcard.jpg',
    editorialCaption: 'A few lines scribbled from somewhere far away.',
  },
  {
    id: 'childhood-toy',
    name: 'Childhood Toy',
    subtitle: 'Stitched plush, kept through every move',
    archetype: 'toy',
    imageUrl: '/images/objects/childhood-toy.jpg',
    editorialCaption: 'Bedrooms outgrown and boxes never quite thrown out.',
  },
  {
    id: 'handwritten-letter',
    name: 'Handwritten Letter',
    subtitle: 'Folded cotton stationery in fountain ink',
    archetype: 'letter',
    imageUrl: '/images/objects/handwritten-letter.jpg',
    editorialCaption: 'Words someone sat down long enough to write by hand.',
  },
];

export const WESTERN_OBJECT_SUGGESTIONS: string[] = [
  "A grandfather's old wristwatch",
  'A childhood baseball glove',
  'A concert ticket from the 1990s',
  'A handwritten family recipe',
  'A first apartment key',
  'A creased road trip map',
  'A childhood bicycle',
  'A postcard from Paris',
  'An old typewriter',
  'A book filled with margin notes',
];

export function inferArchetypeFromName(name: string): ObjectArchetype {
  const lower = name.toLowerCase();

  if (/\b(camera|polaroid|kodak|leica|lens|photograph|photo)\b/.test(lower)) {
    return 'camera';
  }
  if (/\b(jacket|coat|sweater|boots|jeans|dress|scarf|hat|glove)\b/.test(lower)) {
    return 'jacket';
  }
  if (/\b(vinyl|record|album|cassette|mixtape|tape|cd|guitar|piano|radio)\b/.test(lower)) {
    return 'vinyl';
  }
  if (/\b(watch|clock|ring|locket|bracelet|necklace|compass|key)\b/.test(lower)) {
    return 'watch';
  }
  if (/\b(mug|cup|teapot|kettle|skillet|pan|bowl|plate|spoon|recipe)\b/.test(lower)) {
    return 'mug';
  }
  if (/\b(postcard|ticket|map|passport|boarding pass|souvenir|stamp)\b/.test(lower)) {
    return 'postcard';
  }
  if (/\b(toy|bear|doll|bicycle|bike|skateboard|mitt|baseball|train|lego)\b/.test(lower)) {
    return 'toy';
  }
  if (/\b(letter|note|notebook|journal|diary|book|typewriter|poem|card)\b/.test(lower)) {
    return 'letter';
  }

  return 'custom';
}
