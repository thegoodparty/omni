def prefix: "urn:pulumi:gp-api-\($env)::gp-api::";
def bucket: "gp-agent-artifacts-\($env)";
def provider: prefix + "pulumi:providers:aws::agent-artifacts-provider";
def provider_version: "7.34.0";
def artifacts:
  ["bucket:Bucket::agent-artifacts-bucket",
   "bucketLifecycleConfiguration:BucketLifecycleConfiguration::agent-artifacts-lifecycle",
   "bucketOwnershipControls:BucketOwnershipControls::agent-artifacts-ownership",
   "bucketPublicAccessBlock:BucketPublicAccessBlock::agent-artifacts-public-access",
   "bucketServerSideEncryptionConfiguration:BucketServerSideEncryptionConfiguration::agent-artifacts-encryption"]
  | map(prefix + "aws:s3/" + .);

def checkpoint:
  if (.deployment.resources | type) != "array" or
     any(.deployment.pending_operations[]?;
       $mode == "checkpoint" or
       (.resource.urn // "" | contains("::agent-artifacts-")) or
       .resource.id == bucket or .resource.inputs.bucket == bucket)
  then error("Missing or pending gp-api checkpoint") else . end
  | [.deployment.resources[] | select(.urn == provider or
      (.urn | contains("::agent-artifacts-")) or .id == bucket or
      .inputs.bucket == bucket)] as $owned
  | if ($owned | length) == 0 then "unmanaged"
    elif ([$owned[].urn] | sort) == (artifacts + [provider] | sort) and
      all($owned[]; (.custom == true and (.delete // false | not) and
        (.external // false | not)) and
        if .urn == provider then
          .inputs.version == provider_version and (.id | type) == "string"
        else
          .id == bucket and .protect == true and
          .provider == (provider + "::" + ($owned[] | select(.urn == provider).id))
        end)
    then "adopted"
    else error("Partial, unexpected, or unprotected artifact ownership; stop")
    end;

def safe_rollout:
  $mode == "release" and (
    (.urn == (prefix + "aws:ecs/service:Service::ecsService") and
     .op == "update" and .diffReasons == ["taskDefinition"]) or
    (.urn == (prefix + "aws:ecs/taskDefinition:TaskDefinition::taskDefinition") and
     .op == "replace" and .diffReasons == ["containerDefinitions"])
  );

def preview:
  if (.steps | type) != "array" or .changeSummary.import != 5 or
     any(.diagnostics[]?; .severity == "error" or
       (.severity == "warning" and (
         (.urn // "" | contains("::agent-artifacts-")) or
         (.message // "" | test("import|agent-artifacts"; "i")))))
  then error("Artifact preview errored, warned about adoption, or lacks five imports")
  else . end
  | [.steps[] | select(.op != "same") | select(safe_rollout | not)] as $changes
  | $ARGS.named.plan[0].resourcePlans as $plan
  | if ([$changes[] | select(.op == "import").urn] | sort) == (artifacts | sort) and
       ([$changes[] | select(.op == "create").urn] == [provider]) and
       ($changes | length) == 6 and
       all($changes[];
         if .urn == provider then
           .newState.inputs | .version == provider_version and
           .region == "us-west-2" and (.allowedAccountIds | fromjson) == ["333022194791"]
         else .newState.protect == true and .newState.inputs.bucket == bucket and
              (.newState.provider | startswith(provider + "::"))
         end) and
       ($plan[provider].steps == ["create"]) and
       all(artifacts[];
         $plan[.].goal | .id == bucket and .protect == true and
         (.provider | startswith(provider + "::")))
    then "\($env): verified five protected imports for \(bucket), plus scoped provider"
    else error("Preview contains unexpected operations or unpinned artifact imports")
    end;

if $env != "dev" and $env != "prod" then error("Expected dev or prod")
elif $mode == "checkpoint" or $mode == "pr-checkpoint" then checkpoint
elif $mode == "review" or $mode == "release" then preview
else error("Expected checkpoint, review, or release")
end
