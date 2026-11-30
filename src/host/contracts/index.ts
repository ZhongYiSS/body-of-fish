/** 三大模块的稳定契约——只有这里的东西允许被引擎和别的程序依赖。 */
export type { Level, SenseEvent, Sensor, SensorContext } from './sense';
export type { MindProvider, MindReply, MindRequest } from './mind';
export type { Mouth, MouthResult, MouthSayOptions, Utterance } from './say';
