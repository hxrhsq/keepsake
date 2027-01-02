/**
 * Hand-written story sentences in the style a language model uses for the three
 * reference conversations. `expected` was decided by reading the conversation, before
 * looking at what the tracer returns: the user turns (1-based) that back the sentence,
 * or 'none' when the owner did not say it.
 */
export interface JudgedSentence {
  sentence: string;
  expected: number[] | 'none';
}

export const MODEL_STYLE_STORIES: Record<string, JudgedSentence[]> = {
  'camera-graduation': [
    { sentence: 'My dad gave me this old film camera when I graduated from college.', expected: [1] },
    { sentence: 'When I graduated from college, my dad gave me this camera.', expected: [1] },
    { sentence: 'This camera was a gift from my father.', expected: [1] },
    { sentence: 'He told me to start documenting my own adventures.', expected: [2] },
    { sentence: 'I took it on a road trip across California with my best friend.', expected: [3] },
    { sentence: 'We stopped in Big Sur, where I photographed her laughing on the hood of the car.', expected: [4] },
    { sentence: 'My best friend and I drove across California, and we stopped in Big Sur.', expected: 'none' },
    { sentence: 'I took a photo of my best friend laughing on the hood of the car.', expected: [3, 4] },
    { sentence: 'It has been my most treasured possession ever since.', expected: 'none' },
    { sentence: 'I gave this camera to my dad when he graduated from college.', expected: 'none' },
    { sentence: 'My dad was laughing on the hood of the car.', expected: 'none' },
    { sentence: 'We stopped in Big Sur when I graduated from college.', expected: 'none' },
  ],
  'watch-loss': [
    { sentence: 'This wristwatch belonged to my grandfather, who passed away in 2019.', expected: [1] },
    { sentence: 'My grandfather died in 2019.', expected: [1] },
    { sentence: 'My grandfather wound it every morning before breakfast and never missed a day.', expected: [1, 2] },
    { sentence: 'Every morning before breakfast, he wound it.', expected: [2] },
    { sentence: 'Now I keep it in the top drawer of my desk.', expected: [3] },
    { sentence: 'I wear it on his birthday.', expected: [3] },
    { sentence: 'I wear it on my birthday.', expected: 'none' },
    { sentence: 'He kept it in the top drawer of his desk.', expected: 'none' },
    { sentence: 'I wound it every morning before breakfast.', expected: 'none' },
    { sentence: 'He missed a day.', expected: 'none' },
    { sentence: 'I still miss him every day.', expected: 'none' },
  ],
  'mug-hesitant-correction': [
    { sentence: 'My roommate Jess gave it to me.', expected: [3] },
    { sentence: 'This mug was given to me by my roommate Jess.', expected: [3] },
    { sentence: 'I think I got it in Seattle, maybe around 2015.', expected: [2, 3] },
    { sentence: 'It now sits by the kettle in my kitchen.', expected: [4] },
    { sentence: 'I got it in Portland.', expected: 'none' },
    { sentence: 'I got it in Seattle in 2015.', expected: 'none' },
    { sentence: 'I gave it to my roommate Jess.', expected: 'none' },
    { sentence: 'Jess sat by the kettle in my kitchen.', expected: 'none' },
  ],
};
