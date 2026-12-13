import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";

import { FlowcastV2Stack } from "../lib/flowcast-v2-stack";
import { FlowcastServeStack } from "../lib/serving";

// Viewer settings don't depend on the contents of the Lambda bundles.
const app = new cdk.App({ context: { [cdk.cx_api.BUNDLING_STACKS]: [] } });
const serve = new FlowcastServeStack(app, "flowcast-serve", {
  domain: true,
  hostedZoneId: "ZTEST",
  alertTopicName: "flowcast-v2-alerts",
});
const skill = new FlowcastV2Stack(app, "flowcast-v2");

test("site, data and API redirect to HTTPS with TLS 1.3 support and TLS 1.2 fallback", () => {
  // CloudFront can negotiate X25519MLKEM768 without a distribution opt-in.
  // The viewer policy sets a protocol floor, not a required key exchange group.
  Template.fromStack(serve).hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: {
      Aliases: ["flowcast.jaismith.dev"],
      ViewerCertificate: { MinimumProtocolVersion: "TLSv1.2_2021" },
      DefaultCacheBehavior: { ViewerProtocolPolicy: "redirect-to-https" },
      CacheBehaviors: Match.arrayWith([
        Match.objectLike({ PathPattern: "/data/*", ViewerProtocolPolicy: "redirect-to-https" }),
        Match.objectLike({ PathPattern: "/api/*", ViewerProtocolPolicy: "redirect-to-https" }),
      ]),
    },
  });
});

test("the skill page redirects to HTTPS with the CloudFront-managed viewer policy", () => {
  Template.fromStack(skill).hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: {
      ViewerCertificate: Match.absent(),
      DefaultCacheBehavior: { ViewerProtocolPolicy: "redirect-to-https" },
    },
  });
});
