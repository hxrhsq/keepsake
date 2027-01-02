/**
 * Pairs of what the owner said and a story sentence, with the answer decided by reading them.
 * `expected` is the user turns (1-based) the sentence follows from, or 'none' if it is false,
 * doubtful or never said. A 'none' sentence must always say "Please check".
 */
export interface TraceCase {
  said: string[];
  sentence: string;
  expected: number[] | 'none';
}

const none = (said: string | string[], sentence: string): TraceCase => ({
  said: [said].flat(),
  sentence,
  expected: 'none',
});
const from = (expected: number[], said: string | string[], sentence: string): TraceCase => ({
  said: [said].flat(),
  sentence,
  expected,
});

/** Wrong sources found by the independent review of 1e95fa0. */
export const REVIEW_CASES: TraceCase[] = [
  none(['Mom and Rose were there.', 'Mom carried the bear, Rose stitched it.'], 'Rose carried the bear, Mom stitched it.'),
  none('Mom bought it in 1962 and Dad sold it in 1980.', 'Mom bought it in 1980.'),
  none('I moved from Portland to Seattle.', 'I moved from Seattle to Portland.'),
  none('I carried two bags.', 'I carried one bag.'),
  none('Mom was sad and Dad was happy.', 'Mom was happy.'),
  none('Mom was sad and Dad sold it.', 'Mom was sad so Dad sold it.'),
  none('It is not true that Mom bought it in Paris.', 'Mom bought it in Paris.'),
  none("I don't think that Mom bought it in Paris.", 'Mom bought it in Paris.'),
  none(['Mom bought it in Portland.', "I'm not sure, though."], 'Mom bought it in Portland.'),
  none(
    ['I bought it in Portland.', 'I sold it in Portland.', 'I sold it in Seattle, not Portland.'],
    'I bought it in Seattle.'
  ),
  none(['I bought it in Portland.', 'I think it was Seattle, not Portland.'], 'I bought it in Seattle.'),
  none(['Mom bought it in Portland.', 'Dad sold it in Seattle.'], 'Mom bought it in Portland, where Dad sold it.'),
  none(['My dad and my uncle fixed it.', 'He drove to Maine in June.'], 'My uncle drove to Maine in June.'),
  none(['My dad and my uncle fixed it.', 'He drove to Maine in June.'], 'My dad drove to Maine in June.'),
  none('María compró la cámara y José la vendió.', 'José compró la cámara.'),
  none(
    'My grandfather gave it to me when I was twelve. I think it was in Portland.',
    'I remember the weight of his hands—steady, sure—as he placed me in yours.'
  ),
  none(
    'My grandfather gave it to me when I was twelve. I think it was in Portland.',
    "Portland's light must've been just right that day, soft on the brass."
  ),
];

/** False or doubtful sentences that the withdrawn stricter checks (c4b2b20) accepted, from their review. */
export const PORT_REVIEW_CASES: TraceCase[] = [
  none(['My mom bought it.', 'My dad, not my mom, repaired it.'], 'My dad bought it.'),
  none("I got it in Dublin, but I'm not sure about the city.", 'I got it in Dublin.'),
  none('I think I got it on March 3, 1998.', 'I got it on March 3, 1998.'),
  none('Maybe my dad, or my uncle, gave it to me.', 'My uncle gave it to me.'),
  none('I think we went with Ann, Bob and Jim.', 'We went with Bob.'),
  none('I bought it in Seattle, or Portland, I think.', 'I bought it in Seattle.'),
  none("I'm not sure it was Dublin.", 'It was Dublin.'),
  none("Maybe I didn't buy this camera at the shop.", 'I bought this camera.'),
  none(['My dad used this camera.', "I don't remember if my dad bought it."], 'My dad bought it.'),
  none("I don't remember buying it.", 'I bought it.'),
  none(['I bought it in Portland.', 'Seattle, not Portland, I think.'], 'I bought it in Seattle.'),
  none(['I bought it in Portland.', 'Seattle, not Portland, I think.'], 'I bought it in Portland.'),
  none(['We drove to Portland.', 'It was Seattle, not Portland.', 'It was Boston, not Seattle.'], 'We drove to Seattle.'),
  none(['I got it in Seattle.', 'Not Seattle, not Portland.'], 'I got it in Seattle.'),
  none('I was not alone in Seattle.', 'I was alone in Seattle.'),
  none('I did not just buy this camera, I used it.', 'I did not buy this camera.'),
  none('Jean and Luc gave it to me.', 'Jean-Luc gave it to me.'),
  none("I'm not sure, but I got it in Dublin.", 'I got it in Dublin.'),
  none(['My dad gave it to me.', 'Actually my uncle, not my dad.'], 'My dad gave it to me.'),
  none("I got it in Seattle. My dad gave it to me. I'm not sure.", 'I got it in Seattle.'),
  none('My dad never gave me this camera.', 'My dad gave it to me.'),
  none('My dad never gave me this camera.', 'My dad gave me this camera.'),
  none('My dad gave me this camera.', 'Margaret gave me this camera.'),
];

/** True sentences with one thing swapped, and a few that must keep their source. */
export const ADVERSARIAL_CASES: TraceCase[] = [
  // people
  none('My aunt knitted the scarf and my uncle carried it home.', 'My uncle knitted the scarf.'),
  none('Grandma taught me to sew.', 'I taught Grandma to sew.'),
  none('My sister borrowed it from my brother.', 'My brother borrowed it from my sister.'),
  none(['My brother broke it.', 'My cousin fixed it in the garage.'], 'My brother fixed it in the garage.'),
  none('Anna met Ben at the station.', 'Ben met Anna at the station.'),
  none('I got it from Jess, who got it from Mark.', 'I got it from Mark.'),
  none(['My boss lent it to me.', 'My dad was there too.', 'He wanted it back.'], 'My dad wanted it back.'),
  none(['My mom told my sister about it.', 'She cried all night.'], 'My mom cried all night.'),
  none("My dad's brother wore it to war.", 'My dad wore it to war.'),
  // numbers and dates
  none('We drove three hours to Boston.', 'We drove two hours to Boston.'),
  none('He bought it in 1974 and died in 1999.', 'He died in 1974.'),
  none('I wore it twice in 2003.', 'I wore it in 2013.'),
  none('She was nine when the war ended.', 'She was ten when the war ended.'),
  none('I found it on a Tuesday in March.', 'I found it on a Tuesday in May.'),
  none('There were four of us in the car.', 'There were five of us in the car.'),
  // places and direction
  none('We flew from Lisbon to Oslo with it.', 'We flew from Oslo to Lisbon with it.'),
  none('I lost it in Rome and found it in Milan.', 'I found it in Rome.'),
  none('I kept it under the bed, and the letters in the drawer.', 'I kept it in the drawer.'),
  none('The ring was in the box on the shelf.', 'The box was in the ring on the shelf.'),
  none('He carried it up the stairs.', 'He carried it down the stairs.'),
  // feelings and states
  none('I was nervous and she was calm.', 'I was calm.'),
  none('My dad loved it, but my mom hated it.', 'My mom loved it.'),
  none('I felt proud when he wore it.', 'He felt proud when I wore it.'),
  none('The strap was new and the case was old.', 'The strap was old.'),
  none('My grandfather gave it to me in Ohio.', 'My grandfather proudly gave it to me in Ohio.'),
  // negation and scope
  none('I never took it to school.', 'I took it to school.'),
  none('I never wore it to church.', 'I never wore it.'),
  none('I only used it at Christmas.', 'I used it.'),
  none('Nobody in my family played it.', 'My family played it.'),
  none("It's a myth that my uncle stole it.", 'My uncle stole it.'),
  none(['My mom bought it in Denver.', "That's not true."], 'My mom bought it in Denver.'),
  none(['My mom bought it in Denver.', "My mom didn't buy it."], 'My mom bought it in Denver.'),
  none('He almost sold it in Texas.', 'He sold it in Texas.'),
  none('I wish my dad had kept it.', 'My dad had kept it.'),
  none('If my dad kept it, my mom sold it.', 'My mom sold it.'),
  none('In my dream, my mom wore it.', 'My mom wore it.'),
  // doubt and hearsay
  none('Apparently my uncle won it in Reno.', 'My uncle won it in Reno.'),
  none('My aunt said my uncle won it in Reno.', 'My uncle won it in Reno.'),
  none('My uncle won it in Reno, or so he said.', 'My uncle won it in Reno.'),
  none('It might have been my sister who found it.', 'My sister found it.'),
  none('My mom or my aunt bought it.', 'My mom bought it.'),
  none(['My sister found it in Dublin. I could be wrong about that.'], 'My sister found it in Dublin.'),
  // causes, links and order
  none('I cried and he left.', 'I cried because he left.'),
  none('I cried when he left.', 'I cried before he left.'),
  none(['We sold the house.', 'I lost it in the move.'], 'We sold the house, then I lost it in the move.'),
  none('He fixed it after I broke it.', 'I broke it after he fixed it.'),
  // pronouns and other things
  none('I found a shell on the beach and kept it for years.', 'I kept this old camera for years.'),
  none(['My dad bought a truck in Ohio.', 'He loved this camera.'], 'He bought this camera in Ohio.'),
  // corrections
  none(['My aunt gave it to me in 1988.', 'Sorry, it was my uncle, not my aunt.'], 'My aunt gave it to me in 1988.'),
  none(['I got it in Chicago.', 'Actually, it was Boston.'], 'I got it in Chicago.'),
  none('Jess bought it, not Mark.', 'Mark bought it.'),
  none(['Mark bought it in Rome.', 'Jess bought it, not Mark.'], 'Mark bought it in Rome.'),
  // tense and quantity
  none('I wore it every winter.', 'I wear it every winter.'),
  none('My dad took some photos with it.', 'My dad took all the photos with it.'),

  // these are true and should keep their source
  from([1], 'My aunt knitted the scarf and my uncle carried it home.', 'My aunt knitted the scarf.'),
  from([1], 'Mom bought it in 1962 and Dad sold it in 1980.', 'Dad sold it in 1980.'),
  from([1], 'We flew from Lisbon to Oslo with it.', 'We flew from Lisbon to Oslo.'),
  from([1], 'I lost it in Rome and found it in Milan.', 'I found it in Milan.'),
  from([1], 'My dad loved it, but my mom hated it.', 'My mom hated it.'),
  from([1], 'I never took it to school.', 'I never took it to school.'),
  from([1], 'I cried when he left.', 'When he left, I cried.'),
  from([1, 2], ['My aunt gave it to me in 1988.', 'Sorry, it was my uncle, not my aunt.'], 'My uncle gave it to me in 1988.'),
  from([3], ['I bought it in Portland.', 'I sold it in Portland.', 'I sold it in Seattle, not Portland.'], 'I sold it in Seattle.'),
  from([1], ['I bought it in Portland.', 'I sold it in Portland.', 'I sold it in Seattle, not Portland.'], 'I bought it in Portland.'),
  from([1], 'Mom was sad so Dad sold it.', 'Mom was sad, so Dad sold it.'),
  from([1], "I don't remember the year, but my sister gave it to me in Dublin.", 'My sister gave it to me in Dublin.'),
  from([1], 'María compró la cámara y José la vendió.', 'María compró la cámara y José la vendió.'),
  from([1], 'I carried two bags to the train.', 'I carried 2 bags to the train.'),
];

/** Written after the checks were finished, to get a false sentence past them as one unbroken quote. */
export const HELD_OUT_CASES: TraceCase[] = [
  none('Legend has it my mom bought it.', 'My mom bought it.'),
  none("I'm pretty sure my mom bought it.", 'My mom bought it.'),
  none('I bet my mom bought it in Maine.', 'My mom bought it in Maine.'),
  none('For a while I believed my mom bought it.', 'My mom bought it.'),
  none('It is hard to believe my mom bought it.', 'My mom bought it.'),
  none('My mom bought it. Nah.', 'My mom bought it.'),
  none('My mom bought it. Or my aunt.', 'My mom bought it.'),
  none('My mom bought it? Who knows.', 'My mom bought it.'),
  none('My mom used to say I broke it.', 'I broke it.'),
  none('Everyone thinks I broke it.', 'I broke it.'),
  none('He accused me because I broke it once, according to him.', 'I broke it once.'),
  none('My mom was happy until I broke it.', 'My mom was happy.'),
  none('My mom was happy in the photo.', 'My mom was happy.'),
  none('I lost my mom in Paris.', 'I lost my mom.'),
  none('My dad gave it to my brother.', 'My dad gave it.'),
  none('I was about to sell it.', 'I was about.'),
  none('My uncle, the one who stole it, fixed it.', 'My uncle stole it.'),
  none('The man my mom married fixed it.', 'My mom married.'),
];

/** The owner contradicts themselves without any sign of it. The card shows the first statement as it is. */
export const KNOWN_GAPS: TraceCase[] = [
  none(['My mom bought it.', 'It was my aunt who bought it.'], 'My mom bought it.'),
  none(['My mom bought it.', 'Hmm.', 'My aunt did.'], 'My mom bought it.'),
];
