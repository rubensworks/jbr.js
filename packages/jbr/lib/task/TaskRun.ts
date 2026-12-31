import { ExperimentLoader } from './ExperimentLoader';
import type { ITaskContext } from './ITaskContext';

/**
 * Runs the run phase of an experiment.
 */
export class TaskRun {
  private readonly context: ITaskContext;
  private readonly combination: number | undefined;
  private readonly filter: string | undefined;

  public constructor(
    context: ITaskContext,
    combination: number | undefined,
    filter: string | undefined,
  ) {
    this.context = context;
    this.combination = combination;
    this.filter = filter;
  }

  public async run(): Promise<void> {
    await ExperimentLoader.requireExperimentPrepared(this.context.experimentPaths.root);
    const leftovers = await this.context.docker.containerCreator.removeLeftovers();
    if (leftovers > 0) {
      this.context.logger.info(`Removed ${leftovers} container(s) that an earlier jbr process left behind`);
    }
    const { experiments, experimentPathsArray } = await (await ExperimentLoader.build(this.context.mainModulePath))
      .instantiateExperiments(this.context.experimentName, this.context.experimentPaths.root);
    for (const [ i, experiment ] of experiments.entries()) {
      if (this.combination === undefined || this.combination === i) {
        // Log status
        if (experiments.length > 1) {
          this.context.logger.info(`🧩 Running experiment combination ${i}`);
        }

        await experiment.run({ ...this.context, experimentPaths: experimentPathsArray[i], filter: this.filter });
      }
    }
  }
}
