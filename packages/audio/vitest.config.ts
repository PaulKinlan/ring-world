import { browserTest } from '@arcward/testkit';

// Cross-origin isolated, as the game is: the wind reads the view snapshot from shared memory.
export default browserTest();
