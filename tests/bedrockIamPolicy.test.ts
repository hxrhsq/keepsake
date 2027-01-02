import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/** Keeps CloudFormation short tags as plain objects, e.g. !Ref X -> { Ref: 'X' }. */
const SHORT_TAGS = ['Equals', 'GetAtt', 'If', 'Join', 'Ref', 'Select', 'Split', 'Sub'];
const customTags = SHORT_TAGS.flatMap((name) => {
  const key = name === 'Ref' ? 'Ref' : `Fn::${name}`;
  return [
    { tag: `!${name}`, resolve: (value: string) => ({ [key]: value }) },
    {
      tag: `!${name}`,
      collection: 'seq' as const,
      resolve: (seq: { toJSON(): unknown }) => ({ [key]: seq }),
    },
  ];
});

// The JSON round trip turns nested YAML nodes into plain data.
const template = JSON.parse(
  JSON.stringify(
    parse(readFileSync(join(process.cwd(), 'backend/template.yaml'), 'utf-8'), { customTags })
  )
);

const NO_VALUE = Symbol('AWS::NoValue');

/** Evaluates the few intrinsic functions the Bedrock policy uses. */
function resolve(node: any, params: Record<string, string>): any {
  const go = (n: any) => resolve(n, params);
  if (Array.isArray(node)) return node.map(go).filter((n) => n !== NO_VALUE);
  if (node === null || typeof node !== 'object') return node;
  const [key] = Object.keys(node);
  const arg = node[key];
  switch (key) {
    case 'Ref':
      return arg === 'AWS::NoValue' ? NO_VALUE : params[arg];
    case 'Fn::Sub':
      return arg.replace(/\$\{([^}]+)\}/g, (_: string, name: string) => params[name]);
    case 'Fn::Split':
      return go(arg[1]).split(arg[0]);
    case 'Fn::Join':
      return go(arg[1]).join(arg[0]);
    case 'Fn::Select':
      return go(arg[1])[arg[0]];
    case 'Fn::Equals':
      return go(arg[0]) === go(arg[1]);
    case 'Fn::If':
      return go(arg[go(template.Conditions[arg[0]]) ? 1 : 2]);
    default:
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, go(v)]));
  }
}

function bedrockStatements(region: string, modelId?: string) {
  const policy = template.Resources.KeepsakeStoryFunction.Properties.Policies[0];
  return resolve(policy, {
    'AWS::Region': region,
    'AWS::AccountId': '111122223333',
    BedrockModelId: modelId ?? template.Parameters.BedrockModelId.Default,
  }).Statement;
}

const novaProIn = (region: string) =>
  `arn:aws:bedrock:${region}::foundation-model/amazon.nova-pro-v1:0`;

describe('Bedrock IAM policy in backend/template.yaml', () => {
  it('covers the default US profile and its model in every destination Region', () => {
    const profileArn =
      'arn:aws:bedrock:us-east-1:111122223333:inference-profile/us.amazon.nova-pro-v1:0';
    const [profile, model, ...rest] = bedrockStatements('us-east-1');

    expect(rest).toEqual([]);
    expect(profile.Resource).toEqual([profileArn]);
    expect(model.Resource).toEqual(['us-east-1', 'us-east-2', 'us-west-2'].map(novaProIn));
    expect(model.Condition).toEqual({
      StringEquals: { 'bedrock:InferenceProfileArn': profileArn },
    });
  });

  it('adds us-west-1 only when the stack runs there', () => {
    const [, model] = bedrockStatements('us-west-1');
    expect(model.Resource).toEqual(
      ['us-east-1', 'us-east-2', 'us-west-2', 'us-west-1'].map(novaProIn)
    );
  });

  it('allows a plain foundation model ID in the stack Region without a profile condition', () => {
    const [model, ...rest] = bedrockStatements('us-east-1', 'amazon.nova-pro-v1:0');
    expect(rest).toEqual([]);
    expect(model.Resource).toEqual([novaProIn('us-east-1')]);
    expect(model.Condition).toBeUndefined();
  });

  it('accepts only the two supported model ID forms, so no wildcard reaches the policy', () => {
    const allowed = new RegExp(template.Parameters.BedrockModelId.AllowedPattern);
    for (const id of [
      template.Parameters.BedrockModelId.Default,
      'amazon.nova-pro-v1:0',
      'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
    ]) {
      expect(allowed.test(id), id).toBe(true);
    }
    for (const id of [
      '',
      '*',
      'us.*',
      'amazon.*',
      'us.amazon.*',
      'amazon.nova-pro-v1:?',
      'us.amazon',
      'eu.amazon.nova-pro-v1:0',
      'apac.amazon.nova-pro-v1:0',
      'global.anthropic.claude-sonnet-4-5-20250929-v1:0',
      'arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-pro-v1:0',
    ]) {
      expect(allowed.test(id), id).toBe(false);
    }
  });

  it('grants only bedrock:InvokeModel and never a wildcard resource', () => {
    for (const modelId of ['us.amazon.nova-pro-v1:0', 'amazon.nova-pro-v1:0']) {
      for (const statement of bedrockStatements('us-east-1', modelId)) {
        expect(statement.Action).toEqual(['bedrock:InvokeModel']);
        expect(JSON.stringify(statement.Resource)).not.toContain('*');
      }
    }
  });
});
