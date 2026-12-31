import type Dockerode from 'dockerode';
import * as fs from 'fs-extra';
import { DockerContainerHandler } from './DockerContainerHandler';
import type { DockerResourceConstraints } from './DockerResourceConstraints';

/**
 * Conveniently create a Docker container.
 */
export class DockerContainerCreator {
  private readonly dockerode: Dockerode;

  public constructor(dockerode: Dockerode) {
    this.dockerode = dockerode;
  }

  /**
   * Start a container.
   * @param options Container options
   */
  public async start(options: IDockerContainerCreatorArgs): Promise<DockerContainerHandler> {
    // Initialize Docker container
    const container = await this.dockerode.createContainer({
      name: options.containerName,
      Hostname: options.containerName,
      Image: options.imageName,
      Tty: true,
      Cmd: options.cmdArgs,
      Entrypoint: options.entrypoint,
      Env: options.env,
      AttachStdout: true,
      AttachStderr: true,
      HostConfig: {
        ...options.hostConfig,
        ...options.resourceConstraints?.toHostConfig(),
      },
    });

    // Attach output of container
    const out = await container.attach({
      stream: true,
      stdout: true,
      stderr: true,
    });

    // Create container handler
    const containerHandler = new DockerContainerHandler(container, out, options.statsFilePath);

    // Write output to logs
    if (options.logFilePath) {
      out.pipe(fs.createWriteStream(options.logFilePath, 'utf8'));
    } else {
      out.resume();
    }

    // Start container
    await container.start();

    return containerHandler;
  }

  /**
   * Remove a container
   * @param name A container name
   */
  public async remove(name: string): Promise<void> {
    const container = this.dockerode.getContainer(name);
    if (container) {
      try {
        await container.remove({ force: true });
      } catch {
        // Ignore errors
      }
    }
  }
}

export interface IDockerContainerCreatorArgs {
  containerName?: string;
  imageName: string;
  cmdArgs?: string[];
  /**
   * Overrides the entrypoint of the image.
   */
  entrypoint?: string[];
  /**
   * Environment variables, in the form 'KEY=value'.
   */
  env?: string[];
  resourceConstraints?: DockerResourceConstraints;
  hostConfig?: Dockerode.HostConfig;
  logFilePath?: string;
  statsFilePath?: string;
}
